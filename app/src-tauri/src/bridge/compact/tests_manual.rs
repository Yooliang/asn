//! #3008 按「交接」的請求：逾時只撤自己那一筆；巡檢拿走的就等它答。各用自己的隊伍，不碰全程序那一列。
use super::*;
use std::time::Duration;

const SID: &str = "sess-0001-aaaa";
const LONG: Duration = Duration::from_secs(10);

async fn outcome(queue: &Mutex<Vec<ManualAsk>>, wait: ManualWait, patience: Duration) -> Result<bool, String> {
    tokio::time::timeout(Duration::from_secs(5), manual_outcome_in(queue, SID, wait, patience)).await.expect("不能一直等")
}

#[tokio::test]
async fn _3008_請求已被取走_超過等待時間才答開始_算開始交接() {
    let (reply, wait) = manual_pair();
    let queue = Mutex::new(Vec::new());
    let mut pending = std::pin::pin!(manual_outcome_in(&queue, SID, wait, Duration::ZERO));
    assert!(tokio::time::timeout(Duration::from_millis(50), &mut pending).await.is_err(), "還沒答就繼續等");
    answer_manual(vec![reply], ManualAnswer::Started);
    assert_eq!(tokio::time::timeout(Duration::from_secs(5), pending).await.expect("答了就回"), Ok(false));
}

#[tokio::test]
async fn _3008_前一個已被取走才逾時_不撤掉後來排的那一個() {
    let (_taken, first) = manual_pair();
    let (reply, second) = manual_pair();
    let queue = Mutex::new(vec![(SID.to_string(), vec![reply])]);
    assert!(tokio::time::timeout(Duration::from_millis(50), manual_outcome_in(&queue, SID, first, Duration::ZERO)).await.is_err(), "前一個繼續等自己的答覆");
    let asks = std::mem::take(&mut *queue.lock().unwrap());
    assert_eq!(asks.len(), 1, "後排的還在隊裡");
    for (_, waiting) in asks {
        answer_manual(waiting, ManualAnswer::Started);
    }
    assert_eq!(outcome(&queue, second, LONG).await, Ok(false));
}

#[tokio::test]
async fn _3008_兩個都還排著_逾時的只撤自己() {
    let (r1, first) = manual_pair();
    let (r2, second) = manual_pair();
    let queue = Mutex::new(vec![(SID.to_string(), vec![r1, r2])]);
    assert!(outcome(&queue, first, Duration::ZERO).await.is_err());
    let asks = std::mem::take(&mut *queue.lock().unwrap());
    assert_eq!(asks.iter().map(|(_, w)| w.len()).collect::<Vec<_>>(), [1]);
    for (_, waiting) in asks {
        answer_manual(waiting, ManualAnswer::Busy);
    }
    assert_eq!(outcome(&queue, second, LONG).await, Ok(true));
}

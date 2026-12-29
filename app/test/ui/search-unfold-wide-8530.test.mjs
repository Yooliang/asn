import { test } from 'node:test'
import { checkSearchFold } from '../helpers/search-fold-page.mjs'

test('#8530 寬畫面：搜尋時收起來的分組與已封存都攤開，看得到人；清掉就回原本收合', () => checkSearchFold(1200))

import liff from '@line/liff/core'
import IsLoggedIn from '@line/liff/is-logged-in'
import Login from '@line/liff/login'
import GetIDToken from '@line/liff/get-id-token'
import GetDecodedIDToken from '@line/liff/get-decoded-id-token'

liff.use(new IsLoggedIn())
liff.use(new Login())
liff.use(new GetIDToken())
liff.use(new GetDecodedIDToken())

export default liff

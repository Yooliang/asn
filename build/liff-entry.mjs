import liff from '@line/liff/core'
import IsInClient from '@line/liff/is-in-client'
import IsLoggedIn from '@line/liff/is-logged-in'
import Login from '@line/liff/login'
import Logout from '@line/liff/logout'
import GetIDToken from '@line/liff/get-id-token'
import GetDecodedIDToken from '@line/liff/get-decoded-id-token'
import OpenWindow from '@line/liff/open-window'

liff.use(new IsInClient())
liff.use(new IsLoggedIn())
liff.use(new Login())
liff.use(new Logout())
liff.use(new GetIDToken())
liff.use(new GetDecodedIDToken())
liff.use(new OpenWindow())

export default liff

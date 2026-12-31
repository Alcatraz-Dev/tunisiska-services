import {FaUsers, FaBell, FaFileContract, FaShieldAlt, FaTaxi, FaTruck, FaBroom, FaShippingFast, FaUserFriends} from 'react-icons/fa'
import {CgMediaLive} from 'react-icons/cg'
import {MdOutlinePermMedia} from 'react-icons/md'
import {MdWeb} from 'react-icons/md'

export const Structure = (S: any) =>
  S.list()
    .title('Tunisiska Services')
    .items([
      S.listItem()
        .title(' Users')
        .icon(FaUsers)
        .child(S.documentList().title('All Users').filter('_type in ["users", "user"]')),

      S.listItem()
        .title(' Friend Requests')
        .icon(FaUserFriends)
        .child(S.documentList().title('All Friend Requests').filter('_type == "friendRequest"')),

      S.listItem()
        .title(' Taxi Orders')
        .icon(FaTaxi)
        .child(S.documentList().title('All Taxi Orders').filter('_type == "taxiOrder"')),
      S.listItem()
        .title(' Flytt utan städning Orders')
        .icon(FaTruck)
        .child(
          S.documentList().title('All Flytt utan städning Orders').filter('_type == "moveOrder"'),
        ),
      S.listItem()
        .title(' Flytt och städning hjälp Orders')
        .icon(FaBroom)
        .child(
          S.documentList().title('All Flytt och städning hjälp Orders').filter('_type == "moveCleaningOrder"'),
        ),
      S.listItem()
        .title(' Shipping Orders')
        .icon(FaShippingFast)
        .child(
          S.documentList().title('All Shipping Orders').filter('_type == "shippingOrder"'),
        ),
      S.listItem()
        .title(' Shipping Schedules')
        .icon(FaShippingFast)
        .child(
          S.documentList().title('All Shipping Schedules').filter('_type == "shippingSchedule"'),
        ),
      S.listItem()
        .title(' Container Orders')
        .icon(FaTruck)
        .child(
          S.documentList().title('All Container Orders').filter('_type == "containerShippingOrder"'),
        ),
      S.listItem()
        .title(' Container Schedules')
        .icon(FaTruck)
        .child(
          S.documentList().title('All Container Schedules').filter('_type == "containerShippingSchedule"'),
        ),

      S.listItem()
        .title(' Announcements')
        .icon(MdOutlinePermMedia)
        .child(S.documentList().title('All Announcements').filter('_type == "announcement"')),

      S.listItem()
        .title(' Live Status')
        .icon(CgMediaLive)
        .child(S.documentList().title('All Live Status').filter('_type == "liveStatus"')),

      S.listItem()
        .title(' Footer')
        .icon(MdWeb)
        .child(
          S.document().title('Footer Configuration').schemaType('footer').documentId('footer'),
        ),

      S.listItem()
        .title(' Terms of Service')
        .icon(FaFileContract)
        .child(S.document().title('Terms of Service').schemaType('terms').documentId('terms')),

      S.listItem()
        .title(' Privacy Policy')
        .icon(FaShieldAlt)
        .child(S.document().title('Privacy Policy').schemaType('policy').documentId('policy')),
    ])

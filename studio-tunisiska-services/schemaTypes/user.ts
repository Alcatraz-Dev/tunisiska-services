import {defineType, defineField} from 'sanity'

export default defineType({
  name: 'users',
  title: 'Users',
  type: 'document',
  fields: [
    defineField({
      name: 'clerkId',
      title: 'Clerk ID',
      type: 'string',
      readOnly: true,
      description: 'Canonical Clerk identity ID. Managed by the backend; edit only through approved server operations.',
    }),
    defineField({
      name: 'clerkProdId',
      title: 'Clerk Production ID',
      type: 'string',
      readOnly: true,
      description: 'Populated when migrating or linking a Production Clerk account whose canonical ID is in external_id.',
    }),
    defineField({
      name: 'recoveryPlaceholder',
      title: 'Recovery Placeholder',
      type: 'boolean',
      readOnly: true,
      description: 'Marks a duplicate Production document that was linked to a canonical profile during account recovery.',
    }),
    defineField({
      name: 'linkedToCanonicalId',
      title: 'Linked To Canonical ID',
      type: 'string',
      readOnly: true,
      description: 'Canonical Clerk ID that this placeholder document is linked to.',
    }),
    defineField({
      name: 'linkedAt',
      title: 'Linked At',
      type: 'datetime',
      readOnly: true,
      description: 'When this document was linked to its canonical profile.',
    }),
    defineField({
      name: 'relayNewConfirmed',
      title: 'New Relay Account Confirmed',
      type: 'boolean',
      readOnly: true,
      description: 'Set when a user explicitly confirms a new Apple Hide My Email account.',
    }),
    defineField({
      name: 'name',
      title: 'Name',
      type: 'string',
    }),
    defineField({
      name: 'userName',
      title: 'User Name',
      type: 'string',
    }),
    defineField({
      name: 'phone',
      title: 'Phone',
      type: 'string',
    }),
    defineField({
      name: 'email',
      title: 'Email',
      type: 'string',
    }),
    defineField({
      name: 'referralCode',
      title: 'Referral Code',
      type: 'string',
    }),
    defineField({
      name: 'referralBy',
      title: 'Referred By Code',
      type: 'string',
    }),
    defineField({
      name: 'referrals',
      title: 'Referrals',
      type: 'array',
      of: [
        {
          type: 'object',
          fields: [
            defineField({ name: 'id', title: 'ID', type: 'string' }),
            defineField({ name: 'clerkId', title: 'Clerk ID', type: 'string' }),
            defineField({ name: 'name', title: 'Name', type: 'string' }),
            defineField({ name: 'joinedAt', title: 'Joined At', type: 'datetime' }),
            defineField({ name: 'status', title: 'Status', type: 'string' }),
            defineField({ name: 'pointsEarned', title: 'Points Earned', type: 'number' }),
          ],
        },
      ],
    }),
    defineField({
      name: 'streak',
      title: 'Daily Reward Streak',
      type: 'number',
      initialValue: 0,
    }),
    defineField({
      name: 'lastRewardDate',
      title: 'Last Daily Reward Date',
      type: 'string',
    }),
    defineField({
      name: 'points',
      title: 'Points',
      type: 'number',
      initialValue: 0,
      validation: (Rule) => Rule.min(0),
    }),
    defineField({
      name: 'transactions',
      title: 'Transactions',
      type: 'array',
      of: [
        {
          type: 'object',
          fields: [
            defineField({
              name: 'id',
              title: 'Transaction ID',
              type: 'string',
            }),
            defineField({
              name: 'type',
              title: 'Type',
              type: 'string',
              options: {
                list: [
                  {title: 'Earned', value: 'earned'},
                  {title: 'Spent', value: 'spent'},
                  {title: 'Withdrawn', value: 'withdrawn'},
                ],
              },
            }),
            defineField({
              name: 'points',
              title: 'Points',
              type: 'number',
            }),
            defineField({
              name: 'description',
              title: 'Description',
              type: 'string',
            }),
            defineField({
              name: 'date',
              title: 'Date',
              type: 'datetime',
            }),
          ],
        },
      ],
    }),
    // Add driver field
    defineField({
      name: 'isDriver',
      title: 'Is Driver',
      type: 'boolean',
      initialValue: false,
    }),
    defineField({
      name: 'driverLocation',
      title: 'Driver Location',
      type: 'geopoint',
      hidden: ({parent}: any) => !parent?.isDriver, // only relevant for drivers
    }),
    // Add admin field
    defineField({
      name: 'isAdmin',
      title: 'Is Admin',
      type: 'boolean',
      initialValue: false,
    }),
    // Written by the app when a phone registers for push.
    defineField({
      name: 'expoPushToken',
      title: 'Expo Push Token',
      type: 'string',
      readOnly: true,
      description: 'Set automatically by the app on a physical device.',
    }),
    defineField({
      name: 'pushPlatform',
      title: 'Push Platform',
      type: 'string',
      readOnly: true,
      options: { list: ['ios', 'android'] },
    }),
    defineField({
      name: 'pushUpdatedAt',
      title: 'Push Token Updated',
      type: 'datetime',
      readOnly: true,
    }),
  ],
  preview: {
    select: {
      title: 'email',
      subtitle: 'clerkId',
    },
  },
})

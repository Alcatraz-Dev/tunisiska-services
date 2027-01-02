# Clerk support request — Sign in with Apple migration blocker

**Status:** Submitted to Clerk support on 2026-12-29 via the official support ticket form. No customer personal data or credentials were included. Awaiting reply. Meanwhile, the application-level legacy browser recovery path passed an isolated end-to-end test on the staging backend on 2026-12-29.

**Subject:** Production migration blocked: Sign in with Apple private-relay identities change from Development shared credentials to custom Production Services ID

Hello Clerk Support,

We are migrating an existing Clerk application from our Development instance to a Production instance and need confirmation of the officially supported path for Sign in with Apple users. We have not started the real migration and are not asking for destructive changes.

## Environment

- Production app: `app_32OceuvVRAK4dStrPkxwWctRFNs`
- Production instance: `ins_3O7CyUIhJzqulOYUHJ10JBQznxf`
- Production domain / Frontend API: `clerk.tunisiskamegaservices.pp.ua`
- Development instance (source): `ins_32Ocetmc0MPYJ1OvzvjLwVkZGUk`
- Source users: 100; destination currently has 3 non-source users
- Source auth methods: 25 password-enabled, 56 Google, 24 Apple (no user has both Google and Apple)
- Apple private relay: 13 Development users use Hide My Email (`@privaterelay.appleid.com`)

## What is different in Production

- In **Development**, Sign in with Apple uses Clerk's **Shared credentials**.
- In **Production**, Sign in with Apple uses **custom credentials**: Services ID `com.alcatrazdev.tunisiskaservices.web`, Team ID `8436MWNDM3`, and our own Sign in with Apple key.
- As expected from Apple's service-specific private-relay behavior, the same Apple ID receives a different private-relay email and a different Apple provider user ID in Production. We verified this with a controlled account: Development relay email/user ID and Production relay email/user ID are different.
- Clerk's migration documentation says social accounts are not copied by `clerk migrate`, and a provider sign-in links to an imported user only when the provider's verified email matches an imported verified email. For these 13 users, the new Production relay email will not match the imported Development relay email, so Clerk will create a new Production user instead of linking to the imported user (which carries the old user ID in `external_id`).

## Questions

1. Is there an officially supported way to migrate or pre-link existing Sign in with Apple external accounts from a Development instance that used Clerk Shared credentials to a Production instance that uses custom Apple credentials?
2. If not, is there a Clerk-supported process (Backend API, Dashboard/admin action, or support-assisted migration) to attach a new Production Apple external account to an imported Production user while preserving that user's `external_id` and Clerk user data? We understand this must only happen after verifying control of both identities, and we do not want any matching based on names or unverified emails.
3. For an imported user who is already signed in to an account with a verified email/password or another linked provider, can Clerk's `createExternalAccount` flow attach a Production Apple account and keep the imported user ID? Is there a Backend API alternative for Apple external accounts?
4. Please confirm that Apple's `transfer_sub` / Sign in with Apple app-transfer mechanism does not apply here, because we are not transferring an Apple app between developer teams; we are moving from Clerk shared Apple credentials to our own Services ID/key within our existing Apple team.
5. If Clerk cannot link these accounts automatically, does Clerk have any objection to or guidance on an application-level recovery flow where:
   - the existing Development identity is proven with a one-time, server-issued recovery code stored only as a hash and issued while the user is authenticated to the Development account;
   - the new Production identity is proven by signing in with Apple on the Production instance;
   - the server links the new Production Clerk user to the preserved canonical application ID of the imported user (`external_id`), using a one-to-one, audited mapping;
   - no accounts are deleted or merged, and no matching is done using names, unverified emails, or client-supplied user IDs?
6. Is there any way to preserve the Development private-relay email address for the same Apple ID when moving to custom Production Apple credentials, or is a different relay address unavoidable?

We are holding the migration and Production OTA release until this is resolved. Any official migration path, Dashboard/API capability, or support-assisted procedure you can provide would be appreciated.

Thank you.

— Tunisiska Mega Services

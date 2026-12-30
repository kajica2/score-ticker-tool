# StaveRoll Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every document under `/users/{userId}/...` belongs strictly to the authenticated user whose `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
2. `ownerId` must always match `request.auth.uid` on create and remain strictly immutable on update.
3. `scoreId` inside `instruments` and `pages` documents must match the parent `{scoreId}` path parameter, and the parent score document must exist and belong to `request.auth.uid`.
4. All document IDs (`userId`, `scoreId`, `instrumentId`, `pageId`) must satisfy `^[a-zA-Z0-9_\-]+$` and length `<= 128`.
5. Every string has an explicit `.size()` cap; every numeric field is bounded to sensible musical ranges (`defaultBpm` in `20..300`, `pageCount` in `1..500`, `timeSignatureNumerator` in `1..32`, `countInBars` in `0..4`, `metronomeVolume` in `0..1`).
6. `staves` array on `PageAnnotation` is strictly bounded (`<= 40` staves per page) and validates its first element when non-empty.
7. Timestamps `createdAt` and `updatedAt` must equal `request.time`.
8. Shadow/extra fields are rejected on create via `hasOnly` and on update via `affectedKeys().hasOnly(...)`.
9. No anonymous or cross-user read, list, create, update, or delete is permitted.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. Unauthenticated read of `/users/alice/scores/s1`.
2. Unverified email user writing `/users/alice/scores/s1`.
3. Cross-user read: `bob` reading `/users/alice/scores/s1`.
4. Cross-user list: `bob` listing `/users/alice/scores`.
5. Owner spoofing on create: `alice` creating `/users/alice/scores/s1` with `ownerId: "bob"`.
6. Owner tampering on update: `alice` changing `ownerId` from `"alice"` to `"bob"`.
7. Shadow field injection on create: adding `isAdmin: true` to a `Score`.
8. Shadow field injection on update: adding `role: "pro"` alongside `title`.
9. Resource poisoning via ID: creating `/users/alice/scores/<150-char invalid id>`.
10. Value poisoning on numeric range: setting `defaultBpm: 999999` or `title: <500 chars>`.
11. Timestamp spoofing: submitting a client timestamp instead of `serverTimestamp()`.
12. Orphaned subcollection create: creating `/users/alice/scores/nonexistent/instruments/inst1` when parent score does not exist.

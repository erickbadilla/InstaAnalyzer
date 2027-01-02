/**
 * @instaanalyzer/api — the local Elysia application.
 *
 * The public surface is deliberately small: a factory + the app type (for
 * Eden-T inference) + a server bootstrap for the CLI.
 */
export { createApp } from "./app";
export type { App } from "./app";
export type { AppDependencies } from "./deps";
export { startServer } from "./server";
export type { LocalServerHandle } from "./server";
export {
  WATCHTOWER_CRON_SCHEDULE,
  createWatchtowerCronHandler,
  runWatchtowerSweep,
} from "./server";
export { serveStatic } from "./static";
export { mapError } from "./plugins/errors";
export { securityPlugin, SecurityRejection } from "./plugins/security";

/**
 * DTO types — the static shapes of the request/response schemas. The
 * dashboard consumes these (it already depends on this package for the `App`
 * type) so the two layers cannot drift apart.
 */
export type {
  AccountDto,
  AnalysisDto,
  BrowserStateDto,
  MovementKindDto,
  MovementPageDto,
  MovementProfileRowDto,
  MovementTrendPointDto,
  ComparedProfileRowDto,
  ComparedKindDiffDto,
  CompareSnapshotsResultDto,
  ErrorDto,
  FollowerMovementDto,
  HealthDto,
  ImportRecordDto,
  OperationDetailDto,
  OperationDto,
  OperationItemDto,
  PairedDeviceDto,
  PairedDeviceListDto,
  PairingClaimResultDto,
  PairingSessionDto,
  PrivacyListDetailDto,
  PrivacyListDto,
  PrivacySelectionPreviewDto,
  ProfileDto,
  ProfileViewRowDto,
  PushSubscribeResultDto,
  PushUnsubscribeResultDto,
  RemoteAccessStatusDto,
  RelationshipCountsDto,
  RelationshipViewDto,
  RevokeResultDto,
  SnapshotDto,
  TailscaleStatusDto,
  TrackedScanAttemptDto,
  TrackedScanFailureReasonDto,
  TrackedScanResultDto,
  TrackedScanStatusDto,
  TrackedSnapshotDto,
  TrackedSnapshotMemberRowDto,
  TrackedSnapshotMembersDto,
  TrackedTargetDto,
  TrackedTargetSummaryDto,
  TrackedMovementDto,
  TrackedMovementKindDto,
  TrackedMovementProfileRowDto,
  TrackedTrendPointDto,
  AddTrackedTargetResultDto,
  VapidPublicKeyDto,
  ViewNameDto,
  ViewSelectionDto,
  ChangeDigestDto,
  ChangeDigestActionDto,
  ChangeDigestSnapshotRefDto,
  ChangeDigestTrackedTargetDto,
} from "./schemas";

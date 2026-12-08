/**
 * The ground-truth review Commands (dev only: the server refuses them unless
 * started with LABEL_EDITING=true). Each returns the updated detail, which
 * goes into that document's `GetGroundTruth` entry, and makes the list stale.
 */
import { ClaimsApi } from "@claim-intake/domain"
import { UiHttpApi } from "effect/ui"
import { GetGroundTruth } from "../queries/GetGroundTruth.ts"
import { ListGroundTruth } from "../queries/ListGroundTruth.ts"
import { ClaimsClient } from "../services/ClaimsClient.ts"

/** `PUT /v1/ground-truth/:id`: save edited labels; marks the document reviewed. */
export class SaveGroundTruth extends UiHttpApi.CommandService<SaveGroundTruth>()("groundTruth/SaveGroundTruth", {
  api: ClaimsApi,
  client: ClaimsClient,
  group: "groundTruth",
  endpoint: "save",
  writes: (detail, { params }) => [GetGroundTruth.set({ params }, detail)],
  invalidates: () => [ListGroundTruth]
}) {}

/** `POST /v1/ground-truth/:id/confirm`: the labels are right as they are. */
export class ConfirmGroundTruth extends UiHttpApi.CommandService<ConfirmGroundTruth>()(
  "groundTruth/ConfirmGroundTruth",
  {
    api: ClaimsApi,
    client: ClaimsClient,
    group: "groundTruth",
    endpoint: "confirm",
    writes: (detail, { params }) => [GetGroundTruth.set({ params }, detail)],
    invalidates: () => [ListGroundTruth]
  }
) {}

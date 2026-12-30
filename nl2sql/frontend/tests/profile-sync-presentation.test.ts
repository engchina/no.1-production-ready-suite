import assert from "node:assert/strict";
import test from "node:test";

import {
  profileSaveProgressPresentation,
  type ProfileSaveProgressStepId,
  type ProfileSaveProgressStepStatus,
} from "../src/features/nl2sql/profileSyncPresentation";
import type {
  ProfileSyncJobData,
  SelectAiDbProfileMutationData,
} from "../src/features/nl2sql/types";

const oracleResult: SelectAiDbProfileMutationData = {
  runtime: "oracle",
  executed: true,
  status: "saved",
  profile_name: "NL2SQL_SALES_PROFILE",
  original_name: "",
  ddl: [],
  warnings: [],
  engine_meta: {},
};

function job(overrides: Partial<ProfileSyncJobData> = {}): ProfileSyncJobData {
  return {
    job_id: "profile-sync-1",
    profile_id: "sales",
    profile_etag: "etag-sales",
    status: "running",
    phase: "syncing_oracle_profile",
    error_code: "",
    error_message_ja: "",
    created_at: "2026-08-29T00:00:00Z",
    ...overrides,
  };
}

function statuses(
  presentation: ReturnType<typeof profileSaveProgressPresentation>,
): Record<ProfileSaveProgressStepId, ProfileSaveProgressStepStatus> {
  assert.ok(presentation);
  return Object.fromEntries(
    presentation.steps.map((step) => [step.id, step.status]),
  ) as Record<ProfileSaveProgressStepId, ProfileSaveProgressStepStatus>;
}

test("profile save progress stays hidden before save and exposes submission failure", () => {
  assert.equal(
    profileSaveProgressPresentation(null),
    null,
  );

  const failed = profileSaveProgressPresentation(null, "Oracle job submit failed");
  assert.equal(failed?.status, "submission_failed");
  assert.equal(failed?.active, false);
  assert.deepEqual(statuses(failed), {
    save_profile: "done",
    sync_oracle_profile: "error",
    verify: "pending",
  });
});

test("profile save progress maps queued and every running phase", () => {
  const queued = profileSaveProgressPresentation(
    job({ status: "queued", phase: "queued" }),
  );
  assert.equal(queued?.active, true);
  assert.deepEqual(statuses(queued), {
    save_profile: "done",
    sync_oracle_profile: "pending",
    verify: "pending",
  });

  assert.deepEqual(
    statuses(profileSaveProgressPresentation(job())),
    {
      save_profile: "done",
      sync_oracle_profile: "running",
      verify: "pending",
    },
  );
  assert.deepEqual(
    statuses(
      profileSaveProgressPresentation(
        job({ phase: "verifying", oracle_result: oracleResult }),
      ),
    ),
    {
      save_profile: "done",
      sync_oracle_profile: "done",
      verify: "running",
    },
  );
});

test("profile save progress completes every step after a successful job", () => {
  const succeeded = profileSaveProgressPresentation(
    job({ status: "succeeded", phase: "succeeded", oracle_result: oracleResult }),
  );
  assert.deepEqual(statuses(succeeded), {
    save_profile: "done",
    sync_oracle_profile: "done",
    verify: "done",
  });
});

test("profile save progress restores Oracle and verification failures", () => {
  const oracleFailure = profileSaveProgressPresentation(
    job({ status: "failed", phase: "failed" }),
  );
  assert.deepEqual(statuses(oracleFailure), {
    save_profile: "done",
    sync_oracle_profile: "error",
    verify: "pending",
  });

  const verifyFailure = profileSaveProgressPresentation(
    job({
      status: "failed",
      phase: "failed",
      oracle_result: oracleResult,
    }),
  );
  assert.deepEqual(statuses(verifyFailure), {
    save_profile: "done",
    sync_oracle_profile: "done",
    verify: "error",
  });
});

test("profile save progress marks unfinished cancellation steps skipped and resets on retry", () => {
  const cancelled = profileSaveProgressPresentation(
    job({
      status: "cancelled",
      phase: "cancelled",
      oracle_result: oracleResult,
    }),
  );
  assert.deepEqual(statuses(cancelled), {
    save_profile: "done",
    sync_oracle_profile: "done",
    verify: "skipped",
  });

  const retry = profileSaveProgressPresentation(
    job({
      job_id: "profile-sync-retry",
      status: "queued",
      phase: "queued",
      retry_of_job_id: "profile-sync-1",
    }),
  );
  assert.equal(retry?.status, "queued");
  assert.equal(retry?.active, true);
  assert.deepEqual(statuses(retry), {
    save_profile: "done",
    sync_oracle_profile: "pending",
    verify: "pending",
  });
});

test("failed_phase identifies the failed step even when results alone are ambiguous", () => {
  // 名称の変更の後始末（旧名の印の消去）で失敗した: Oracle は反映済みでも、反映の工程の失敗として出す。
  assert.deepEqual(
    statuses(
      profileSaveProgressPresentation(
        job({
          status: "failed",
          phase: "failed",
          failed_phase: "syncing_oracle_profile",
          oracle_result: oracleResult,
        }),
      ),
    ),
    {
      save_profile: "done",
      sync_oracle_profile: "error",
      verify: "pending",
    },
  );
  assert.deepEqual(
    statuses(
      profileSaveProgressPresentation(
        job({
          status: "failed",
          phase: "failed",
          failed_phase: "verifying",
          oracle_result: oracleResult,
        }),
      ),
    ),
    {
      save_profile: "done",
      sync_oracle_profile: "done",
      verify: "error",
    },
  );
});

import type { ProfileSyncJobData, ProfileSyncJobStatus } from "./types";

export const PROFILE_SAVE_PROGRESS_STEP_IDS = [
  "save_profile",
  "sync_oracle_profile",
  "verify",
] as const;

export type ProfileSaveProgressStepId = (typeof PROFILE_SAVE_PROGRESS_STEP_IDS)[number];
export type ProfileSaveProgressStepStatus =
  | "pending"
  | "running"
  | "done"
  | "error"
  | "skipped";
export type ProfileSaveProgressStatus = ProfileSyncJobStatus | "submission_failed";

export interface ProfileSaveProgressStep {
  id: ProfileSaveProgressStepId;
  status: ProfileSaveProgressStepStatus;
}

export interface ProfileSaveProgressPresentation {
  active: boolean;
  status: ProfileSaveProgressStatus;
  steps: ProfileSaveProgressStep[];
}

function initialSteps(): ProfileSaveProgressStep[] {
  return [
    { id: "save_profile", status: "done" },
    { id: "sync_oracle_profile", status: "pending" },
    { id: "verify", status: "pending" },
  ];
}

function updateStep(
  steps: ProfileSaveProgressStep[],
  id: ProfileSaveProgressStepId,
  status: ProfileSaveProgressStepStatus,
) {
  return steps.map((step) => (step.id === id ? { ...step, status } : step));
}

function cancelledSteps(
  steps: ProfileSaveProgressStep[],
  job: ProfileSyncJobData,
) {
  let next = steps;
  next = updateStep(
    next,
    "sync_oracle_profile",
    job.oracle_result ? "done" : "skipped",
  );
  return updateStep(next, "verify", "skipped");
}

/**
 * 保存APIと永続Oracle同期jobを、SQL生成と同じ形の表示モデルへ正規化する。
 * failed phase はterminal保存時に失われるため、永続化済みresultから失敗工程を復元する。
 */
export function profileSaveProgressPresentation(
  job: ProfileSyncJobData | null,
  submissionError?: string,
): ProfileSaveProgressPresentation | null {
  let steps = initialSteps();

  if (!job) {
    if (!submissionError) return null;
    steps = updateStep(steps, "sync_oracle_profile", "error");
    return { active: false, status: "submission_failed", steps };
  }

  if (job.status === "queued") {
    return { active: true, status: job.status, steps };
  }

  if (job.status === "succeeded") {
    steps = updateStep(steps, "sync_oracle_profile", "done");
    steps = updateStep(steps, "verify", "done");
    return { active: false, status: job.status, steps };
  }

  if (job.status === "failed") {
    // backend が失敗した工程を残していれば、それを正とする（結果の有無からの推定より確か）。
    if (job.failed_phase === "verifying") {
      steps = updateStep(steps, "sync_oracle_profile", "done");
      steps = updateStep(steps, "verify", "error");
      return { active: false, status: job.status, steps };
    }
    if (job.failed_phase === "queued" || job.failed_phase === "syncing_oracle_profile") {
      steps = updateStep(steps, "sync_oracle_profile", "error");
      return { active: false, status: job.status, steps };
    }
    if (!job.oracle_result) {
      steps = updateStep(steps, "sync_oracle_profile", "error");
    } else {
      steps = updateStep(steps, "sync_oracle_profile", "done");
      steps = updateStep(steps, "verify", "error");
    }
    return { active: false, status: job.status, steps };
  }

  if (job.status === "cancelled") {
    return {
      active: false,
      status: job.status,
      steps: cancelledSteps(steps, job),
    };
  }

  if (job.phase === "verifying") {
    steps = updateStep(steps, "sync_oracle_profile", "done");
    steps = updateStep(steps, "verify", "running");
  } else {
    steps = updateStep(steps, "sync_oracle_profile", "running");
  }

  return { active: true, status: job.status, steps };
}

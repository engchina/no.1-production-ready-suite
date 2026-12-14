import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import type { OntologyBuildJob } from "./types";
import type { WorkflowProgressStepStatus } from "../components/WorkflowProgressStrip";

export { conceptKinds, conceptGraph, nodeConceptKind } from "./conceptModel";
export type { ConceptKind } from "./conceptModel";

export function conceptLabel(kind: string) { return t(`ontologyResults.kind.${kind}`); }

interface Progress {
  id: string;
  label: string;
  status: WorkflowProgressStepStatus;
  statusLabel: string;
  description?: ReactNode;
  content?: ReactNode;
  testId?: string;
  dataStatus?: string;
  elapsedLabel?: string;
  open?: boolean;
}

/** auto の構築の段（#6457）。backend の definition_phases と同じ名前・順。 */
export const buildStages = ["prepare", "concepts", "joins", "save"] as const;
export type Stage = typeof buildStages[number];

export function buildEventStage(phase: string | null | undefined): Stage | undefined {
  return (buildStages as readonly string[]).includes(phase ?? "") ? phase as Stage : undefined;
}

/** backend が報告する 4 段をそのまま並べる。進み具合（表 n/N など）は段の detail_ja に入る。 */
export function orderedBuildProgress(
  job: OntologyBuildJob,
  elapsed: (start?: string | null, end?: string | null) => string,
  stageEvents: Partial<Record<Stage, ReactNode>> = {},
): Progress[] {
  const terminal = ["succeeded", "succeeded_with_warnings", "failed", "cancelled"].includes(job.status);
  return buildStages.map(id => {
    const phase = job.definition_phases?.find(p => p.name === id);
    let status: WorkflowProgressStepStatus =
      phase?.status === "succeeded" ? "done" : phase?.status === "failed" ? "error" : phase?.status ?? "pending";
    // 終わった job に残った実行中・待機の段は、成功なら完了、それ以外は省略に寄せる。
    if (terminal && (status === "running" || status === "pending")) status = job.status.startsWith("succeeded") ? "done" : "skipped";
    const dataStatus = status === "done" ? "succeeded" : status === "error" ? "failed" : status;
    return {
      id,
      label: t(`markdownOntology.progress.${id}`),
      status,
      dataStatus,
      testId: `ontology-build-stage-${id}`,
      statusLabel: t(`profiles.ontologyBuild.stepStatus.${dataStatus}`),
      elapsedLabel: phase?.started_at ? elapsed(phase.started_at, phase.finished_at) : undefined,
      open: status === "running" || status === "error",
      description: phase?.detail_ja || undefined,
      content: stageEvents[id],
    };
  });
}

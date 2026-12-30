import {describe, expect, it} from "vitest";
import type {EvaluationMetrics} from "@/lib/api";
import {EVALUATION_METRIC_NAMES, EVALUATION_PERSPECTIVES, STANDARD_ANSWER_METRICS, metricCaseCount, metricValue, metricLabel, formatMetricValue, orderedThresholdEntries} from "./evaluation-metrics";
const result = (values:Partial<EvaluationMetrics>={}):EvaluationMetrics => ({case_count:1,error_count:0,evaluation_suite:"standard",passed:null,threshold_failures:[],failure_reason_counts:{},case_results:[],...values});
describe("三指標の共通契約",()=>{
 it("両ページで検索二・回答一の順を使う",()=>{
  expect(EVALUATION_PERSPECTIVES.map(({id,metrics})=>[id,metrics.length])).toEqual([["retrieval",2],["answer",1]]);
  expect(EVALUATION_METRIC_NAMES.map(metricLabel)).toEqual(["必要な根拠の取得率","正解文書の順位（MRR）","回答の正確性"]);
  expect([...STANDARD_ANSWER_METRICS]).toEqual(["answer_correctness"]);
 });
 it("未評価を0点や合格と混同しない",()=>{
  expect(formatMetricValue(null)).toBe("未評価");expect(formatMetricValue(0)).toBe("0%");
  expect(metricValue(result(),"answer_correctness")).toBeNull();
  expect(metricCaseCount(result({metric_case_counts:{mrr:0}}),"mrr")).toBe(0);
 });
 it("削除した指標を閾値に戻さない",()=>{
  expect(orderedThresholdEntries({mrr:0.8,faithfulness:1,answer_pass_rate:1,requirement_coverage:1,claim_support_rate:1})).toEqual([["mrr",0.8]]);
  // 保存済みの古い結果の指標の名前は、表示名に置き換えずそのまま返す（列としては出さない）。
  expect(metricLabel("requirement_coverage")).toBe("requirement_coverage");
 });
});

it("全閾値を共通の表示順に並べる",()=>{
 expect(orderedThresholdEntries(Object.fromEntries([...EVALUATION_METRIC_NAMES].reverse().map(name=>[name,0.9]))).map(([name])=>name)).toEqual(EVALUATION_METRIC_NAMES);
});
it("対象件数は未指定と零件を区別する",()=>{
 expect(metricCaseCount(result(),"mrr")).toBeNull();
 expect(metricCaseCount(result({metric_case_counts:{mrr:2}}),"mrr")).toBe(2);
});
it("零と小数を正しく百分率表示し、欠損値は未評価にする",()=>{
 expect(formatMetricValue(0.125)).toBe("12.5%");expect(formatMetricValue(1)).toBe("100%");expect(formatMetricValue(undefined)).toBe("未評価");expect(formatMetricValue(NaN)).toBe("未評価");
});

it("支持の未評価を意味の不支持と別の理由で表示する", async () => {
 const {failureReasonLabel}=await import("./evaluation-metrics");
 expect(failureReasonLabel("claim_unassessed")).toBe("主張の支持を確認できていない");
 expect(failureReasonLabel("unsupported_claim")).not.toBe(failureReasonLabel("claim_unassessed"));
 expect(failureReasonLabel("answer_generation_fallback")).toBe("回答文を生成できず参考情報を返した");
 expect(failureReasonLabel("answer_generation_fallback")).not.toBe(failureReasonLabel("case_error"));
});

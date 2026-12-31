import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildMetadataInputTexts,
  sampleSummary,
  samplingRows,
} from "../src/features/nl2sql/metadataSql.ts";
import type { MetadataInputObject } from "../src/features/nl2sql/types.ts";

const appSource = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

const object: MetadataInputObject = {
  name: "ORDERS",
  owner: "ADMIN",
  qualified_name: "ADMIN.ORDERS",
  object_type: "table",
  row_count: 0,
  comment: "",
  constraints: ["PK_ORDERS P(ORDER_ID)", "FK_ORDERS_CUSTOMER R(CUSTOMER_ID)"],
  annotations: [{ name: "ALIASES", value: "orders" }],
  columns: [
    {
      column_name: "ORDER_ID",
      logical_name: "注文ID",
      data_type: "NUMBER",
      nullable: false,
      comment: "",
      sample_values: ["100", "101"],
      profile: { sampling: "sampled", is_unique: true },
    },
    {
      column_name: "STATUS",
      logical_name: "状態",
      data_type: "VARCHAR2(10)",
      nullable: true,
      comment: "注文の状態",
      sample_values: ["A", "B"],
      annotations: [{ name: "DESCRIPTION", value: "注文の状態" }],
      profile: { sampling: "sampled", complete_values: true },
    },
    {
      column_name: "EMAIL",
      logical_name: "",
      data_type: "VARCHAR2(100)",
      nullable: true,
      comment: "",
      sample_values: [],
      profile: { sampling: "pii", pii_category: "email" },
    },
  ],
};

test("buildMetadataInputTexts builds structure, keys, sampling status and annotations", () => {
  const texts = buildMetadataInputTexts([object]);
  assert.match(texts.structureText, /OBJECT: ADMIN\.ORDERS/);
  assert.match(texts.structureText, /STATUS: VARCHAR2\(10\) NULLABLE=Y COMMENT=注文の状態/);
  assert.match(texts.primaryKeyText, /PK_ORDERS/);
  assert.match(texts.foreignKeyText, /FK_ORDERS_CUSTOMER/);
  assert.match(texts.sampleText, /ORDER_ID: 100, 101 \[UNIQUE\]/);
  assert.match(texts.sampleText, /STATUS: A, B \[ALL\]/);
  // 個人情報の列は値を出さず、採らなかった理由を出す。
  assert.match(texts.sampleText, /EMAIL: \[pii:email\]/);
  assert.match(texts.annotationText, /\(TABLE\) {2}ALIASES='orders'/);
  assert.match(texts.annotationText, /STATUS {2}DESCRIPTION='注文の状態'/);
});

test("sampleSummary and samplingRows describe each column", () => {
  assert.equal(sampleSummary({ ...object.columns[0], profile: null }), "[not_profiled]");
  const rows = samplingRows([object]);
  assert.deepEqual(
    rows.map((row) => row.key),
    ["ADMIN.ORDERS.ORDER_ID", "ADMIN.ORDERS.STATUS", "ADMIN.ORDERS.EMAIL"]
  );
  assert.equal(rows[2].qualifiedName, "ADMIN.ORDERS");
});

test("metadata SQL management pages keep execution state across navigation", () => {
  const keepAliveStart = appSource.indexOf("const KEEP_ALIVE_PAGES: readonly KeepAlivePage[] = [");
  const keepAliveEnd = appSource.indexOf("];", keepAliveStart);
  const keepAliveBlock = appSource.slice(keepAliveStart, keepAliveEnd);

  assert.match(keepAliveBlock, /APP_ROUTES\.commentManagement/u);
  assert.match(keepAliveBlock, /<CommentManagementPage \/>/u);
  assert.match(keepAliveBlock, /APP_ROUTES\.annotationManagement/u);
  assert.match(keepAliveBlock, /<AnnotationManagementPage \/>/u);
  assert.match(keepAliveBlock, /APP_ROUTES\.domainManagement/u);
  assert.match(keepAliveBlock, /<DomainManagementPage \/>/u);
  assert.doesNotMatch(
    appSource,
    /<Route path=\{APP_ROUTES\.commentManagement\} element=\{<CommentManagementPage \/>/u
  );
  assert.doesNotMatch(
    appSource,
    /<Route path=\{APP_ROUTES\.annotationManagement\} element=\{<AnnotationManagementPage \/>/u
  );
  assert.doesNotMatch(
    appSource,
    /<Route path=\{APP_ROUTES\.domainManagement\} element=\{<DomainManagementPage \/>/u
  );
});

import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import {
  ADB_INFO_QUERY_KEY,
  DATABASE_SETTINGS_QUERY_KEY,
  DatabaseSettingsPage,
  type DatabaseSettingsApi,
  type DatabaseSettingsData,
} from "../src";

const pending = () => new Promise<never>(() => undefined);
const api: DatabaseSettingsApi = {
  getDatabaseSettings: pending,
  updateDatabaseSettings: pending,
  uploadDatabaseWallet: pending,
  downloadDatabaseWallet: pending,
  testDatabaseSettings: pending,
  getAdbInfo: pending,
  updateAdbSettings: pending,
  startAdb: pending,
  stopAdb: pending,
  getAidpIntegration: pending,
};

function render(node: React.ReactNode, client = new QueryClient()) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ConfirmProvider>{node}</ConfirmProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("DatabaseSettingsPage", () => {
  it("読み込み中は状態表示を出す", () => {
    const html = render(<DatabaseSettingsPage api={api} />);
    expect(html).toContain('data-testid="settings-database-loading"');
    expect(html).toContain("データベース設定を読み込んでいます");
    // 既定でも経過時間付きの読み込み表示（TimedLoadingState）と Skeleton にする（RAG / Agent は既定を使う）。
    expect(html).toContain('data-testid="settings-database-loading-processing"');
    expect(html).toContain("経過時間");
  });

  it("製品の読み込み中表示に差し替えられる", () => {
    const html = render(
      <DatabaseSettingsPage api={api} loadingFallback={<p data-testid="product-loading" />} />,
    );
    expect(html).toContain('data-testid="product-loading"');
    expect(html).not.toContain('data-testid="settings-database-loading"');
  });

  it("接続カードは共有 Card の既定の見出しで、secret は SecretField、保存の操作行は FormActionBar にする（#296）", () => {
    const settings: DatabaseSettingsData = {
      user: "app",
      dsn: "db_high",
      driver_mode: "thin",
      connection_security: "wallet_mtls",
      client_lib_dir: "",
      wallet_dir: "/wallet",
      wallet_uploaded: true,
      available_services: ["db_high"],
      has_password: true,
      has_wallet_password: false,
      readiness: "ok",
      embedding_dimension: 1536,
      vector_column: "EMBEDDING",
      adb_ocid: "",
      region: "ap-osaka-1",
      config_source: "runtime",
    };
    const client = new QueryClient();
    client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, settings);
    const html = render(<DatabaseSettingsPage api={api} />, client);

    // 主カードは独自の余白・区切り線・大きい見出しを持たない。
    expect(html).not.toMatch(/[\s"]p-6[\s"]/);
    expect(html).not.toContain("border-b border-border pb-5");
    // DB パスワードは保存済み、Wallet パスワードは未設定のバッジ。削除の指定は保存済みの値だけに出す。
    expect(html).toMatch(/<input[^>]*id="oracle-password"[^>]*type="password"|<input[^>]*type="password"[^>]*id="oracle-password"/);
    expect(html).toMatch(/data-status-variant="success"[^>]*>.*?保存済み<\/span>/);
    expect(html).toMatch(/data-status-variant="neutral"[^>]*>.*?未設定<\/span>/);
    expect(html).toContain("保存済みパスワードを削除する");
    expect(html).not.toContain("保存済み Wallet パスワードを削除する");
    // 操作行は FormActionBar。保存は form の submit のまま。
    expect(html).toContain('aria-label="データベース設定の操作"');
    expect(html).toContain('aria-label="Autonomous Database の操作"');
    const save = (html.match(/<button\b[^>]*data-form-action-id="save"[^>]*>/g) ?? []).find((tag) =>
      tag.includes('type="submit"'),
    );
    expect(save).toBeDefined();
    expect(html).not.toContain("保存中");
    // サポートするリージョンの保存値では案内を出さない（#660）。
    expect(html).not.toContain("はサポートしていません");
    // Wallet の状態は色の文字ではなく StatusBadge（アイコン付き）で、ラベルの行の右端に出す（#722・#6255）。
    expect(html).toMatch(/Wallet（ZIP）[\s\S]*?<\/label><span data-status-variant="success"[^>]*><span class="pr-icon-line"><svg[\s\S]*?<\/svg><\/span><span[^>]*>設定済み<\/span><\/span>/);
    expect(html).not.toContain("Wallet状態");
  });

  it("パスワードの欄は保存済み・未保存とも偽のマスク（*）の placeholder を出さない（#6253）", () => {
    for (const saved of [true, false]) {
      const settings: DatabaseSettingsData = {
        user: "app",
        dsn: "db_high",
        driver_mode: "thin",
        connection_security: "wallet_mtls",
        client_lib_dir: "",
        wallet_dir: "/wallet",
        wallet_uploaded: true,
        available_services: ["db_high"],
        has_password: saved,
        has_wallet_password: saved,
        readiness: "ok",
        embedding_dimension: 1536,
        vector_column: "EMBEDDING",
        adb_ocid: "",
        region: "ap-osaka-1",
        config_source: "runtime",
      };
      const client = new QueryClient();
      client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, settings);
      const html = render(<DatabaseSettingsPage api={api} />, client);

      const passwordInputs = html.match(/<input[^>]*type="password"[^>]*>/g) ?? [];
      expect(passwordInputs.length).toBeGreaterThanOrEqual(2);
      for (const input of passwordInputs) expect(input).not.toMatch(/placeholder="[^"]*\*/);
    }
  });

  it("ADB のリージョンの保存値がChicago のときは案内を出さず、候補に無い保存値だけ選び直しを案内する", () => {
    const settings: DatabaseSettingsData = {
      user: "app",
      dsn: "db_high",
      driver_mode: "thin",
      connection_security: "wallet_mtls",
      client_lib_dir: "",
      wallet_dir: "/wallet",
      wallet_uploaded: true,
      available_services: ["db_high"],
      has_password: true,
      has_wallet_password: false,
      readiness: "ok",
      embedding_dimension: 1536,
      vector_column: "EMBEDDING",
      adb_ocid: "ocid1.autonomousdatabase.oc1.us-chicago-1.example",
      region: "us-chicago-1",
      config_source: "runtime",
    };
    const client = new QueryClient();
    client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, settings);
    const html = render(<DatabaseSettingsPage api={api} />, client);

    expect(html).toMatch(/<button\b[^>]*id="adb-region"[^>]*>[\s\S]*?us-chicago-1/);
    expect(html).not.toContain("はサポートしていません");
    client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, { ...settings, region: "xx-synthetic-1" });
    const unsupported = render(<DatabaseSettingsPage api={api} />, client);
    expect(unsupported).toContain("保存済みのリージョン xx-synthetic-1 はサポートしていません。");
    // 状態で変わる文は欄の説明（helper）ではなく、欄のエラーにする（モデルの設定のリージョンと同じ。#6308）。
    expect(unsupported).toMatch(/<button\b[^>]*id="adb-region"[^>]*aria-invalid="true"/);
    // Wallet が未設定のときは neutral の StatusBadge（SecretField の「未設定」と同じ。#722・#6255）。
    const missingWallet = new QueryClient();
    missingWallet.setQueryData(DATABASE_SETTINGS_QUERY_KEY, { ...settings, wallet_uploaded: false });
    expect(render(<DatabaseSettingsPage api={api} />, missingWallet)).toMatch(
      /Wallet（ZIP）[\s\S]*?<\/label><span data-status-variant="neutral"[^>]*>[\s\S]*?未設定<\/span>/,
    );
  });
  it("欄は FormGrid に置き、値の種類の段の幅にする。OCID は全幅、placeholder は欄に収まる短い例（#1891）", () => {
    const settings: DatabaseSettingsData = {
      user: "app",
      dsn: "",
      driver_mode: "thin",
      connection_security: "wallet_mtls",
      client_lib_dir: "",
      wallet_dir: "",
      wallet_uploaded: false,
      available_services: [],
      has_password: false,
      has_wallet_password: false,
      readiness: "ok",
      embedding_dimension: 1536,
      vector_column: "EMBEDDING",
      adb_ocid: "",
      region: "ap-osaka-1",
      config_source: "runtime",
    };
    const client = new QueryClient();
    client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, settings);
    client.setQueryData(ADB_INFO_QUERY_KEY, {
      status: "not_configured",
      message: "ADB OCID が設定されていません。",
      id: null,
      display_name: null,
      lifecycle_state: null,
      db_name: null,
      cpu_core_count: null,
      data_storage_size_in_tbs: null,
      region: "ap-osaka-1",
    });
    const html = render(<DatabaseSettingsPage api={api} />, client);

    // 接続カードと ADB カードの欄の並びはどちらも FormGrid。
    expect(html.match(/data-form-grid="2"/g)?.length).toBeGreaterThanOrEqual(2);
    // DB ユーザーは名前の段（md）。
    expect(html).toMatch(/<div class="[^"]*field-width-md[^"]*"><input[^>]*id="oracle-user"/);
    // Wallet のサービス名（候補が無いときの入力欄）は名前の段（md）。
    expect(html).toMatch(/<div class="[^"]*field-width-md[^"]*"><input[^>]*id="oracle-wallet-service"/);
    // ADB OCID は長い値なので全幅（2 列にまたがる）。
    expect(html).toMatch(/<div class="[^"]*col-span-full[^"]*"[^>]*><label[^>]*for="adb-ocid"/);
    // 未設定の欄の placeholder は状態だけ。設定の場所（.env の変数）は欄の説明に書かない（#6301）。
    expect(html).toMatch(/<input[^>]*id="adb-ocid"[^>]*placeholder="未設定"/);
    expect(html).toContain("起動・停止と Wallet の取得の対象にする Autonomous Database です。");
    // 設定の場所は、未設定のときの警告（何が起きたか + どうするか）にだけ書く。
    const helper = html.match(/起動・停止と Wallet の取得の対象にする Autonomous Database です。/g);
    expect(helper).toHaveLength(1);
    expect(html.match(/PLATFORM_ORACLE_ADB_OCID/g)).toHaveLength(1);
    expect(html).toContain("ADB OCID が未設定です。");
    expect(html).toContain("platform/.env の PLATFORM_ORACLE_ADB_OCID に設定してください");
    expect(html).not.toContain("ADB OCID が設定されていません。");
    // サーバーの中の保存先は出さない。
    expect(html).not.toContain("保存先");
  });
});

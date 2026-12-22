/** `GET / POST` の応答のうち、画面が使う値（backend は `pr_system_settings.oracle_credential`）。 */
export interface OracleCredentialData {
  credential_name: string;
  schema_name: string;
  exists: boolean;
  oci_auth_ready: boolean;
  missing_fields: string[];
}

/** 作成・再作成の明示の操作。 */
export interface OracleCredentialCreateRequest {
  confirmation: string;
  recreate: boolean;
}

#!/usr/bin/env bash
# 使い捨ての Oracle Free 内に照会専用の接続先を用意する。
set -eu
umask 077
password="Br$(openssl rand -hex 12)_Aa1"
docker exec -i "${ORACLE_CONTAINER:-oracle}" sqlplus -s / as sysdba <<SQL
WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER=FREEPDB1;
CREATE USER P4_READER IDENTIFIED BY "$password";
GRANT CREATE SESSION TO P4_READER;
EXIT
SQL
printf 'BOUNDARY_READER_PASSWORD=%s\n' "$password" >> "$1"

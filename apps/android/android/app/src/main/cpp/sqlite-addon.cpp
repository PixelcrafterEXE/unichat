// Native SQLite for the Android backend: a small N-API add-on over the SQLite amalgamation (the source comes from the npm package
// better-sqlite3, see CMakeLists.txt). Only N-API is used, so it does not depend on the V8 of the nodejs-mobile build.
// JS side: src/sqlite-shim.ts. All calls are synchronous, on the thread that owns the JS environment.
//   open(path) -> handle   close(handle)   exec(handle, sql)
//   all(handle, sql, params[], maxRows) -> rows[]        (maxRows 0 = all)
//   run(handle, sql, params[]) -> [changes, lastInsertRowid]
#define NAPI_VERSION 8
#include <node_api.h>
#include <cmath>
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>
#include "sqlite3.h"

namespace {
// Compiled statements are kept per SQL text and reused (reset + new bindings): compiling is a large part of a small query's cost, and the
// backend runs the same few statements thousands of times in a row (a history import writes each message, its sync record and its search
// entry). Calls are synchronous and read every row before they return, so a cached statement is never in use twice at once.
struct Db {
  sqlite3 *h = nullptr; std::unordered_map<std::string, sqlite3_stmt *> cache;
  void clearCache() { for (auto &e : cache) sqlite3_finalize(e.second); cache.clear(); }
};
const size_t CACHE_MAX = 200; // dynamic SQL (IN lists of varying length) must not grow it without bound
/** Done with a statement: reset it for the next use (a cached one stays compiled). */
void done(sqlite3_stmt *st) { sqlite3_reset(st); sqlite3_clear_bindings(st); }

napi_value fail(napi_env env, const std::string &msg, const char *code = "ERR_SQLITE_ERROR") { bool p = false; napi_is_exception_pending(env, &p); if (!p) napi_throw_error(env, code, msg.c_str()); return nullptr; }
napi_value failDb(napi_env env, sqlite3 *h, int rc) {
  std::string m = h ? sqlite3_errmsg(h) : sqlite3_errstr(rc);
  switch (rc & 0xff) { case SQLITE_CORRUPT: return fail(env, m, "SQLITE_CORRUPT"); case SQLITE_NOTADB: return fail(env, m, "SQLITE_NOTADB"); default: return fail(env, m); }
}
bool str(napi_env env, napi_value v, std::string &out) {
  size_t n = 0; if (napi_get_value_string_utf8(env, v, nullptr, 0, &n) != napi_ok) return false;
  out.resize(n + 1); if (napi_get_value_string_utf8(env, v, &out[0], n + 1, &n) != napi_ok) return false;
  out.resize(n); return true;
}
Db *db(napi_env env, napi_value v) {
  void *p = nullptr; napi_valuetype t; if (napi_typeof(env, v, &t) != napi_ok || t != napi_external || napi_get_value_external(env, v, &p) != napi_ok || !p) { fail(env, "not a database handle"); return nullptr; }
  Db *d = static_cast<Db *>(p); if (!d->h) { fail(env, "database is not open"); return nullptr; } return d;
}

int bindOne(napi_env env, sqlite3_stmt *st, int i, napi_value v) {
  napi_valuetype t; if (napi_typeof(env, v, &t) != napi_ok) return SQLITE_MISUSE;
  switch (t) {
    case napi_undefined: case napi_null: return sqlite3_bind_null(st, i);
    case napi_boolean: { bool b = false; napi_get_value_bool(env, v, &b); return sqlite3_bind_int(st, i, b); }
    case napi_number: { double d = 0; napi_get_value_double(env, v, &d); if (std::floor(d) == d && std::fabs(d) <= 9007199254740991.0) return sqlite3_bind_int64(st, i, (sqlite3_int64)d); return sqlite3_bind_double(st, i, d); }
    case napi_bigint: { int64_t n = 0; bool ok = false; if (napi_get_value_bigint_int64(env, v, &n, &ok) != napi_ok || !ok) return SQLITE_RANGE; return sqlite3_bind_int64(st, i, n); }
    case napi_string: { std::string s; if (!str(env, v, s)) return SQLITE_MISUSE; return sqlite3_bind_text64(st, i, s.data(), s.size(), SQLITE_TRANSIENT, SQLITE_UTF8); }
    case napi_object: {
      bool is = false; void *p = nullptr; size_t n = 0;
      if (napi_is_buffer(env, v, &is) == napi_ok && is) { if (napi_get_buffer_info(env, v, &p, &n) != napi_ok) return SQLITE_MISUSE; return n ? sqlite3_bind_blob64(st, i, p, n, SQLITE_TRANSIENT) : sqlite3_bind_zeroblob(st, i, 0); }
      return SQLITE_MISUSE;
    }
    default: return SQLITE_MISUSE;
  }
}

/** Compiles `sql` (exactly one statement) and binds the parameters; nullptr with a pending exception on failure. */
sqlite3_stmt *prepare(napi_env env, Db *d, napi_value sqlV, napi_value paramsV) {
  std::string sql; if (!str(env, sqlV, sql)) { fail(env, "sql must be a string"); return nullptr; }
  sqlite3_stmt *st = nullptr; int rc;
  auto it = d->cache.find(sql);
  if (it != d->cache.end()) st = it->second;
  else {
    rc = sqlite3_prepare_v2(d->h, sql.c_str(), (int)sql.size() + 1, &st, nullptr);
    if (rc != SQLITE_OK) { failDb(env, d->h, rc); return nullptr; }
    if (!st) { fail(env, "the statement is empty"); return nullptr; }
    if (d->cache.size() >= CACHE_MAX) d->clearCache();
    d->cache.emplace(sql, st);
  }
  uint32_t n = 0; if (napi_get_array_length(env, paramsV, &n) != napi_ok) { done(st); fail(env, "params must be an array"); return nullptr; }
  for (uint32_t i = 0; i < n; i++) {
    napi_value v; napi_get_element(env, paramsV, i, &v);
    rc = bindOne(env, st, (int)i + 1, v);
    if (rc != SQLITE_OK) { done(st); fail(env, "cannot bind parameter " + std::to_string(i + 1) + (rc == SQLITE_RANGE ? ": out of range" : "")); return nullptr; }
  }
  return st;
}

napi_value column(napi_env env, sqlite3_stmt *st, int c) {
  napi_value v = nullptr;
  switch (sqlite3_column_type(st, c)) {
    case SQLITE_INTEGER: napi_create_int64(env, sqlite3_column_int64(st, c), &v); break;
    case SQLITE_FLOAT: napi_create_double(env, sqlite3_column_double(st, c), &v); break;
    case SQLITE_TEXT: { auto *s = (const char *)sqlite3_column_text(st, c); napi_create_string_utf8(env, s ? s : "", s ? (size_t)sqlite3_column_bytes(st, c) : 0, &v); break; }
    case SQLITE_BLOB: { const void *b = sqlite3_column_blob(st, c); napi_create_buffer_copy(env, (size_t)sqlite3_column_bytes(st, c), b ? b : "", nullptr, &v); break; }
    default: napi_get_null(env, &v);
  }
  return v;
}

napi_value Open(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  std::string path; if (argc < 1 || !str(env, a[0], path)) return fail(env, "open(path)");
  sqlite3 *h = nullptr; int rc = sqlite3_open_v2(path.c_str(), &h, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nullptr);
  if (rc != SQLITE_OK) { failDb(env, h, rc); sqlite3_close_v2(h); return nullptr; }
  sqlite3_extended_result_codes(h, 1); sqlite3_busy_timeout(h, 5000);
  Db *d = new Db; d->h = h;
  napi_value ext; if (napi_create_external(env, d, [](napi_env, void *p, void *) { Db *x = static_cast<Db *>(p); x->clearCache(); if (x->h) sqlite3_close_v2(x->h); delete x; }, nullptr, &ext) != napi_ok) { sqlite3_close_v2(h); delete d; return fail(env, "out of memory"); }
  return ext;
}
napi_value Close(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Db *d = argc < 1 ? nullptr : db(env, a[0]); if (!d) return nullptr;
  d->clearCache();
  int rc = sqlite3_close_v2(d->h); if (rc != SQLITE_OK) return failDb(env, d->h, rc);
  d->h = nullptr; return nullptr;
}
napi_value Exec(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value a[2]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Db *d = argc < 2 ? nullptr : db(env, a[0]); if (!d) return nullptr;
  std::string sql; if (!str(env, a[1], sql)) return fail(env, "exec(handle, sql)");
  int rc = sqlite3_exec(d->h, sql.c_str(), nullptr, nullptr, nullptr);
  return rc == SQLITE_OK ? nullptr : failDb(env, d->h, rc);
}
napi_value All(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value a[4]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  if (argc < 4) return fail(env, "all(handle, sql, params, maxRows)");
  Db *d = db(env, a[0]); if (!d) return nullptr;
  uint32_t max = 0; napi_get_value_uint32(env, a[3], &max);
  sqlite3_stmt *st = prepare(env, d, a[1], a[2]); if (!st) return nullptr;
  const int cols = sqlite3_column_count(st);
  std::vector<napi_value> names(cols);
  for (int c = 0; c < cols; c++) napi_create_string_utf8(env, sqlite3_column_name(st, c), NAPI_AUTO_LENGTH, &names[c]);
  napi_value out; napi_create_array(env, &out);
  int rc; uint32_t n = 0;
  while ((rc = sqlite3_step(st)) == SQLITE_ROW) {
    napi_handle_scope scope; napi_open_handle_scope(env, &scope); // a big result must not keep one handle per cell alive
    napi_value row; napi_create_object(env, &row);
    for (int c = 0; c < cols; c++) napi_set_property(env, row, names[c], column(env, st, c));
    napi_set_element(env, out, n++, row);
    napi_close_handle_scope(env, scope);
    if (max && n >= max) { rc = SQLITE_DONE; break; }
  }
  if (rc != SQLITE_DONE) { failDb(env, d->h, rc); done(st); return nullptr; }
  done(st);
  return out;
}
napi_value Run(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value a[3]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  if (argc < 3) return fail(env, "run(handle, sql, params)");
  Db *d = db(env, a[0]); if (!d) return nullptr;
  sqlite3_stmt *st = prepare(env, d, a[1], a[2]); if (!st) return nullptr;
  int rc; while ((rc = sqlite3_step(st)) == SQLITE_ROW) {}
  if (rc != SQLITE_DONE) { failDb(env, d->h, rc); done(st); return nullptr; }
  done(st);
  napi_value out, v; napi_create_array_with_length(env, 2, &out);
  napi_create_int64(env, sqlite3_changes64(d->h), &v); napi_set_element(env, out, 0, v);
  napi_create_int64(env, sqlite3_last_insert_rowid(d->h), &v); napi_set_element(env, out, 1, v);
  return out;
}
}

NAPI_MODULE_INIT() {
  const struct { const char *n; napi_callback f; } fns[] = {{"open", Open}, {"close", Close}, {"exec", Exec}, {"all", All}, {"run", Run}};
  for (auto &x : fns) { napi_value f; napi_create_function(env, x.n, NAPI_AUTO_LENGTH, x.f, nullptr, &f); napi_set_named_property(env, exports, x.n, f); }
  napi_value v; napi_create_string_utf8(env, sqlite3_libversion(), NAPI_AUTO_LENGTH, &v); napi_set_named_property(env, exports, "version", v);
  return exports;
}

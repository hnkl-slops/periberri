// Stand-in for `libperry_stdlib.a` of Perry 0.5.1665 in iOS builds. `ios_sdk.rs` of the Studio builds and links it.
//
// That library brings its own copy of the runtime, but its iOS build lacks the regular expressions. A game that links it
// gets them from `libperry_runtime.a`, together with a second runtime that nothing starts, and aborts at the first one.
// Perry only needs these functions from the library. They switch on features that this file leaves out, such as the
// global `fetch`, for which `libperry_runtime.a` prints that it is missing.
//
// A version of Perry that needs another function fails to link and names it.

void *js_stdlib_install_bundled_streams(void) { return 0; }
void *js_stdlib_install_compiled(void) { return 0; }
void *js_stdlib_install_compression_gzip(void) { return 0; }
void *js_stdlib_install_crypto(void) { return 0; }
void *js_stdlib_install_database_sqlite(void) { return 0; }
void *js_stdlib_install_events(void) { return 0; }
void *js_stdlib_install_external_http_client_pump(void) { return 0; }
void *js_stdlib_install_external_http_server_pump(void) { return 0; }
void *js_stdlib_install_external_net_pump(void) { return 0; }
void *js_stdlib_install_external_net_tls(void) { return 0; }
void *js_stdlib_install_external_tls_server(void) { return 0; }
void *js_stdlib_install_external_zlib_pump(void) { return 0; }
void *js_stdlib_install_tls_runtime(void) { return 0; }
void *js_stdlib_install_turnloop_http_client(void) { return 0; }
void *js_stdlib_install_web_fetch(void) { return 0; }
void *js_stdlib_register_feature_installer(void) { return 0; }

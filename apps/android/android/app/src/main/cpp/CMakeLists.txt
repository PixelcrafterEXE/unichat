cmake_minimum_required(VERSION 3.22.1)
project(unimsg_node C CXX)

# nodejs-mobile prebuilt, unpacked by scripts/fetch-nodejs-mobile.mjs into app/libnode/{include,bin/<abi>/libnode.so}
set(LIBNODE ${CMAKE_SOURCE_DIR}/../../../libnode)

add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES IMPORTED_LOCATION ${LIBNODE}/bin/${ANDROID_ABI}/libnode.so)

add_library(unimsg-node SHARED native-lib.cpp)
target_include_directories(unimsg-node PRIVATE ${LIBNODE}/include/node)
target_compile_features(unimsg-node PRIVATE cxx_std_17)
target_link_libraries(unimsg-node node log)

# Native SQLite for the backend (src/sqlite-shim.ts): our N-API add-on + the SQLite amalgamation that the npm package better-sqlite3 carries
# (pinned by pnpm-lock.yaml; its own add-on is not used). Linked against libnode.so so the N-API symbols resolve in the app's linker namespace.
get_filename_component(SQLITE ${CMAKE_SOURCE_DIR}/../../../../../node_modules/better-sqlite3/deps/sqlite3 REALPATH)
if(NOT EXISTS ${SQLITE}/sqlite3.c)
  message(FATAL_ERROR "SQLite source not found (${SQLITE}): run pnpm install")
endif()
add_library(unimsg_sqlite SHARED sqlite-addon.cpp ${SQLITE}/sqlite3.c)
target_include_directories(unimsg_sqlite PRIVATE ${LIBNODE}/include/node ${SQLITE})
target_compile_features(unimsg_sqlite PRIVATE cxx_std_17)
# WAL + synchronous=NORMAL: a commit does not wait for the flash. temp_store in memory: no spill files. Not multi-threaded per connection.
target_compile_definitions(unimsg_sqlite PRIVATE SQLITE_THREADSAFE=2 SQLITE_DEFAULT_WAL_SYNCHRONOUS=1 SQLITE_TEMP_STORE=2 SQLITE_DQS=0 SQLITE_OMIT_LOAD_EXTENSION SQLITE_DEFAULT_MEMSTATUS=0 SQLITE_LIKE_DOESNT_MATCH_BLOBS SQLITE_USE_URI=0)
target_compile_options(unimsg_sqlite PRIVATE -O2 -fvisibility=hidden)
target_link_options(unimsg_sqlite PRIVATE -Wl,-z,max-page-size=16384)
target_link_libraries(unimsg_sqlite node)

// Node-API bridge for the Blood engine. The engine owns formats, transactions and file writes; this
// file owns what has to be shared between processes: file mappings, locks and the reader table.
// Linux declares open file description locks only for GNU sources.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include <node_api.h>

#include "engine.h"

#define E_BUSY (-100)
#define E_SYSTEM (-101)
#define E_CLOSED (-102)
#define E_FULL (-103)

// A trap leaves its handle unusable, which later calls report as ENGINE_LOST.
enum { ENGINE_TRAP = 0, ENGINE_OK = 1, ENGINE_ANCESTOR = 2, ENGINE_LOST = -1, ENGINE_UNSUPPORTED = -6 };

// Lock bytes sit past any data the main file can hold.
#define LOCK_BASE ((off_t)1 << 60)
#define LOCK_GATE (LOCK_BASE + 0)      // held while opening or closing
#define LOCK_PRESENCE (LOCK_BASE + 1)  // shared by every open connection
#define LOCK_WRITER (LOCK_BASE + 2)
#define LOCK_SLOT (LOCK_BASE + 16)     // one per reader slot, held for the connection's life

// Same layout as in engine/tree.blood and engine/mem.blood.
#define HEADER_SLOT 2048
#define LOG_START 32

#define SLOTS 500
#define STATS 5
// Same as in engine/index.blood.
#define INDEX_SLOTS 64
// Closing compacts a file whose free space exceeds this share of the space in use.
#define COMPACT_SHARE 8
#define COPY_CHUNK ((size_t)1 << 20)
#define IN_BUFFER 16384
#define IN_BUFFER_KEPT 1048576
// Same limit as in engine/value.blood.
#define MAX_SHAPE_BYTES 4096

typedef struct {
  _Alignas(64) _Atomic uint64_t reading;  // generation + 1 while a read runs, else 0
  _Atomic uint32_t pinned;                // a backup reads: commits postpone their checkpoint
} Slot;

typedef struct {
  // generation << 32 | committed tail. One word, so a reader never pairs one with the other's peer.
  _Atomic uint64_t state;
  _Atomic uint32_t dirty;      // a writer is changing files; set at rest it means that writer died
  _Atomic uint32_t undrained;  // the log still belongs to the previous generation
  _Atomic uint64_t spared[INDEX_SLOTS];  // records each index saved reading since the last checkpoint
  Slot slots[SLOTS];
} Shared;

typedef struct {
  bool open;
  bool writing;
  uint64_t engine;
  uint64_t files;
  int fd_main, fd_log, fd_shm;
  uint8_t *f, *w;
  size_t f_len, w_len;
  Shared *shm;
  int slot;
  uint64_t state;
  uint32_t busy_ms, sync;
  uint64_t checkpoint_bytes, reclaim_bytes, log_bytes;
  uint32_t index_records, index_scans, index_limit;
  bool wish;  // the last query showed that an index is worth building
  uint8_t *out;
  size_t out_cap;
  napi_ref out_ref;
  uint8_t *in;
  size_t in_cap;
  char *path_main, *path_log, *path_shm;
  char error[512];
} Conn;

typedef struct {
  Conn **conns;
  uint32_t count;
} Env;

static uint32_t state_gen(uint64_t s) { return (uint32_t)(s >> 32); }
static uint64_t state_tail(uint64_t s) { return (uint32_t)s; }
static uint64_t make_state(uint64_t gen, uint64_t tail) { return gen << 32 | (uint32_t)tail; }

static int64_t fail_system(Conn *c, const char *what, const char *path) {
  snprintf(c->error, sizeof c->error, "%s %s: %s", what, path, strerror(errno));
  return E_SYSTEM;
}

static bool write_all(int fd, const uint8_t *p, size_t n, off_t at) {
  while (n > 0) {
    ssize_t w = pwrite(fd, p, n < COPY_CHUNK ? n : COPY_CHUNK, at);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) return false;
    p += w;
    n -= (size_t)w;
    at += w;
  }
  return true;
}

// --- locks -------------------------------------------------------------------------------------

static bool try_lock(int fd, off_t at, short type) {
  struct flock l = {.l_type = type, .l_whence = SEEK_SET, .l_start = at, .l_len = 1};
  int r;
  do r = fcntl(fd, F_OFD_SETLK, &l); while (r < 0 && errno == EINTR);
  return r == 0;
}

static uint64_t now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_nsec / 1000000;
}

// Sleeps a little longer each round, up to a millisecond. False once `deadline` has passed.
static bool back_off(uint64_t deadline, long *ns) {
  if (now_ms() >= deadline) return false;
  struct timespec t = {.tv_nsec = *ns};
  nanosleep(&t, NULL);
  if (*ns < 1000000) *ns *= 2;
  return true;
}

static int64_t wait_lock(Conn *c, off_t at) {
  if (try_lock(c->fd_main, at, F_WRLCK)) return ENGINE_OK;
  uint64_t deadline = now_ms() + c->busy_ms;
  for (long ns = 20000;;) {
    if (errno != EAGAIN && errno != EACCES) return fail_system(c, "lock", c->path_main);
    if (!back_off(deadline, &ns)) return E_BUSY;
    if (try_lock(c->fd_main, at, F_WRLCK)) return ENGINE_OK;
  }
}

static void unlock(Conn *c, off_t at) { try_lock(c->fd_main, at, F_UNLCK); }

// --- mappings ----------------------------------------------------------------------------------

static int64_t map_file(Conn *c, int fd, const char *path, uint8_t **p, size_t *len) {
  struct stat st;
  if (fstat(fd, &st) < 0) return fail_system(c, "stat", path);
  if ((size_t)st.st_size == *len) return ENGINE_OK;
  if (*p) munmap(*p, *len);
  *p = NULL;
  *len = 0;
  if (st.st_size == 0) return ENGINE_OK;
  void *m = mmap(NULL, (size_t)st.st_size, PROT_READ, MAP_SHARED, fd, 0);
  if (m == MAP_FAILED) return fail_system(c, "map", path);
  *p = m;
  *len = (size_t)st.st_size;
  return ENGINE_OK;
}

static int64_t map_main(Conn *c) { return map_file(c, c->fd_main, c->path_main, &c->f, &c->f_len); }
static int64_t map_log(Conn *c) { return map_file(c, c->fd_log, c->path_log, &c->w, &c->w_len); }

static int64_t grow_log(Conn *c, uint64_t need) {
  if (need <= c->w_len) return ENGINE_OK;
  if (need > UINT32_MAX) {
    snprintf(c->error, sizeof c->error, "transaction does not fit the 4 GB log");
    return E_SYSTEM;
  }
  uint64_t want = c->log_bytes;
  while (want < need) want *= 2;
  if (ftruncate(c->fd_log, (off_t)want) < 0) return fail_system(c, "grow", c->path_log);
  return map_log(c);
}

// --- following other processes -------------------------------------------------------------------

#define TRY(x)                \
  do {                        \
    int64_t r_ = (x);         \
    if (r_ <= 0) return r_;   \
  } while (0)

// Brings the engine up to the published state `s`.
static int64_t follow(Conn *c, uint64_t s) {
  if (s == c->state) return ENGINE_OK;
  uint64_t from = c->state;
  c->state = 0;
  if (state_tail(s) > c->w_len) TRY(map_log(c));
  if (from == 0 || state_gen(s) != state_gen(from)) {
    TRY(map_main(c));
    TRY(dbl_load(c->engine, c->f, c->f_len, c->w, c->w_len, (uint64_t)state_gen(s) + 1));
  }
  if (state_tail(s) > LOG_START) {
    int64_t tail = dbl_replay(c->engine, c->f, c->f_len, c->w, state_tail(s));
    if (tail <= 0) return tail;
    if ((uint64_t)tail != state_tail(s)) {
      snprintf(c->error, sizeof c->error, "log of %s ends early", c->path_main);
      return -3;
    }
  }
  c->state = s;
  return ENGINE_OK;
}

// Pins the published generation so that no writer reuses its space, then catches up with it.
static int64_t read_begin(Conn *c) {
  if (c->writing) return ENGINE_OK;
  uint64_t s = atomic_load(&c->shm->state);
  for (;;) {
    atomic_store(&c->shm->slots[c->slot].reading, (uint64_t)state_gen(s) + 1);
    uint64_t again = atomic_load(&c->shm->state);
    if (state_gen(again) == state_gen(s)) {
      s = again;
      break;
    }
    s = again;
  }
  return follow(c, s);
}

static void read_end(Conn *c) {
  if (!c->writing) atomic_store_explicit(&c->shm->slots[c->slot].reading, 0, memory_order_release);
}

static bool slot_is_dead(Conn *c, int i) {
  if (i == c->slot || !try_lock(c->fd_main, LOCK_SLOT + i, F_WRLCK)) return false;
  atomic_store(&c->shm->slots[i].reading, 0);
  atomic_store(&c->shm->slots[i].pinned, 0);
  unlock(c, LOCK_SLOT + i);
  return true;
}

static bool backup_running(Conn *c) {
  for (int i = 0; i < SLOTS; i++) {
    if (atomic_load(&c->shm->slots[i].pinned) && !slot_is_dead(c, i)) return true;
  }
  return false;
}

// Waits until nobody reads a generation older than `gen`. A reader that died is recognized by the
// lock it no longer holds.
static int64_t drain(Conn *c, uint32_t gen) {
  uint64_t deadline = now_ms() + c->busy_ms;
  for (int i = 0; i < SLOTS; i++) {
    _Atomic uint64_t *r = &c->shm->slots[i].reading;
    for (long ns = 20000;;) {
      uint64_t v = atomic_load(r);
      if (v == 0 || v - 1 >= gen || i == c->slot) break;
      if (slot_is_dead(c, i)) break;
      if (!back_off(deadline, &ns)) return E_BUSY;
    }
  }
  return ENGINE_OK;
}

// --- writing -------------------------------------------------------------------------------------

// Hands the log over to the loaded generation once the last reader of the previous one is gone.
static int64_t reset_log(Conn *c, uint64_t reclaim) {
  uint64_t s = atomic_load(&c->shm->state);
  TRY(drain(c, state_gen(s)));
  TRY(dbl_reset_log(c->engine, c->files, c->f_len, reclaim, c->sync));
  atomic_store(&c->shm->undrained, 0);
  TRY(map_main(c));
  return ENGINE_OK;
}

// Rebuilds the shared state from the files after a writer died or a checkpoint failed half way.
// Needs the writer lock.
static int64_t recover(Conn *c) {
  c->state = 0;
  TRY(map_main(c));
  TRY(map_log(c));
  int64_t gen = dbl_load(c->engine, c->f, c->f_len, c->w, c->w_len, 0);
  if (gen <= 0) return gen;
  int64_t log = dbl_log_state(c->engine, c->w, c->w_len);
  if (log <= 0) return log;
  uint64_t s = make_state((uint64_t)gen - 1, LOG_START);
  if (log == 1) {
    int64_t tail = dbl_replay(c->engine, c->f, c->f_len, c->w, c->w_len);
    if (tail <= 0) return tail;
    s = make_state((uint64_t)gen - 1, (uint64_t)tail);
  }
  atomic_store(&c->shm->undrained, log == 2);
  atomic_store(&c->shm->state, s);
  atomic_store(&c->shm->dirty, 0);
  c->state = s;
  if (log == 2) TRY(reset_log(c, c->reclaim_bytes));
  return grow_log(c, 1);
}

static int64_t write_ready(Conn *c) {
  if (atomic_load(&c->shm->dirty)) return recover(c);
  TRY(follow(c, atomic_load(&c->shm->state)));
  if (atomic_load(&c->shm->undrained)) return reset_log(c, c->reclaim_bytes);
  return ENGINE_OK;
}

static int64_t write_begin(Conn *c) {
  TRY(wait_lock(c, LOCK_WRITER));
  int64_t r = write_ready(c);
  if (r <= 0) unlock(c, LOCK_WRITER);
  else c->writing = true;
  return r;
}

static void write_end(Conn *c) {
  c->writing = false;
  unlock(c, LOCK_WRITER);
}

static int64_t checkpoint(Conn *c, uint32_t mode, uint64_t reclaim) {
  uint64_t spared[INDEX_SLOTS];
  for (int i = 0; i < INDEX_SLOTS; i++) spared[i] = atomic_exchange(&c->shm->spared[i], 0);
  TRY(dbl_credit(c->engine, spared, INDEX_SLOTS));
  atomic_store(&c->shm->dirty, 1);
  int64_t gen = dbl_checkpoint(c->engine, c->files, c->f, c->f_len, c->w, state_tail(c->state), mode, c->sync);
  if (gen <= 0) return gen;  // Still dirty: the next writer rebuilds from the files.
  // Mapped again even at the same size, so that the pages the merge read stop counting as ours.
  if (c->f) munmap(c->f, c->f_len);
  c->f = NULL;
  c->f_len = 0;
  TRY(map_main(c));
  c->state = make_state((uint64_t)gen - 1, LOG_START);
  atomic_store(&c->shm->undrained, 1);
  atomic_store(&c->shm->state, c->state);
  atomic_store(&c->shm->dirty, 0);
  return reset_log(c, reclaim);
}

static int64_t rollback(Conn *c) { return dbl_rollback(c->engine, c->f, c->f_len, c->w, state_tail(c->state)); }

static int64_t commit(Conn *c) {
  int64_t pending = dbl_pending(c->engine);
  if (pending <= 1) return pending;
  uint64_t tail = state_tail(c->state);
  TRY(grow_log(c, tail + (uint64_t)pending - 1));
  atomic_store(&c->shm->dirty, 1);
  int64_t to = dbl_commit(c->engine, c->files, c->sync);
  if (to <= 0) {
    if (dbl_void_tail(c->engine, c->files) > 0) atomic_store(&c->shm->dirty, 0);
    return to;
  }
  c->state = make_state(state_gen(c->state), (uint64_t)to);
  atomic_store(&c->shm->state, c->state);
  atomic_store(&c->shm->dirty, 0);
  // The transaction is committed; a checkpoint that cannot run now is tried again by the next one.
  if ((uint64_t)to >= c->checkpoint_bytes && !backup_running(c)) checkpoint(c, 0, c->reclaim_bytes);
  return ENGINE_OK;
}

// --- opening and closing -------------------------------------------------------------------------

static void release(Conn *c) {
  if (c->files) dbl_close_files(c->files);
  if (c->engine) dbl_free(c->engine);
  if (c->f) munmap(c->f, c->f_len);
  if (c->w) munmap(c->w, c->w_len);
  if (c->shm) munmap(c->shm, sizeof(Shared));
  if (c->fd_shm >= 0) close(c->fd_shm);
  if (c->fd_log >= 0) close(c->fd_log);
  if (c->fd_main >= 0) close(c->fd_main);
  free(c->in);
  free(c->path_main);
  free(c->path_log);
  free(c->path_shm);
  c->files = c->engine = 0;
  c->f = c->w = c->in = NULL;
  c->shm = NULL;
  c->fd_main = c->fd_log = c->fd_shm = -1;
  c->path_main = c->path_log = c->path_shm = NULL;
  c->open = false;
}

static int64_t start_engine(Conn *c) {
  c->engine = dbl_new();
  if (!c->engine) return ENGINE_TRAP;
  TRY(dbl_index_policy(c->engine, c->index_records, c->index_scans, c->index_limit));
  c->files = dbl_open_files(c->engine, (uint8_t *)c->path_main, strlen(c->path_main), (uint8_t *)c->path_log, strlen(c->path_log));
  return c->files ? ENGINE_OK : -2;
}

static int64_t open_gated(Conn *c) {
  bool alone = try_lock(c->fd_main, LOCK_PRESENCE, F_WRLCK);
  if (!alone && !try_lock(c->fd_main, LOCK_PRESENCE, F_RDLCK)) return fail_system(c, "lock", c->path_main);
  c->fd_shm = open(c->path_shm, O_RDWR | O_CREAT | O_CLOEXEC, 0644);
  if (c->fd_shm < 0) return fail_system(c, "open", c->path_shm);
  if (alone) {
    // Written out rather than extended: a hole that cannot get disk space later would raise SIGBUS.
    static const uint8_t none[sizeof(Shared)];
    if (!write_all(c->fd_shm, none, sizeof none, 0)) return fail_system(c, "write", c->path_shm);
  } else {
    struct stat st;
    if (fstat(c->fd_shm, &st) < 0) return fail_system(c, "stat", c->path_shm);
    if (st.st_size != sizeof(Shared)) {
      snprintf(c->error, sizeof c->error, "%s was removed, or another version of deepblood has the database open", c->path_shm);
      return E_SYSTEM;
    }
  }
  void *m = mmap(NULL, sizeof(Shared), PROT_READ | PROT_WRITE, MAP_SHARED, c->fd_shm, 0);
  if (m == MAP_FAILED) return fail_system(c, "map", c->path_shm);
  c->shm = m;
  for (c->slot = 0; c->slot < SLOTS; c->slot++) {
    if (try_lock(c->fd_main, LOCK_SLOT + c->slot, F_WRLCK)) break;
  }
  if (c->slot == SLOTS) return E_FULL;
  atomic_store(&c->shm->slots[c->slot].reading, 0);
  atomic_store(&c->shm->slots[c->slot].pinned, 0);

  c->fd_log = open(c->path_log, O_RDWR | O_CREAT | O_CLOEXEC, 0644);
  if (c->fd_log < 0) return fail_system(c, "open", c->path_log);
  TRY(start_engine(c));
  if (alone) {
    TRY(recover(c));
    // After a power cut the log may hold whole frames past a lost one. Folding it now keeps a later
    // recovery from taking them for new.
    if (state_tail(c->state) > LOG_START) TRY(checkpoint(c, 0, c->reclaim_bytes));
    if (!try_lock(c->fd_main, LOCK_PRESENCE, F_RDLCK)) return fail_system(c, "lock", c->path_main);
  }
  return ENGINE_OK;
}

static int64_t open_conn(Conn *c) {
  c->fd_main = open(c->path_main, O_RDWR | O_CREAT | O_CLOEXEC, 0644);
  if (c->fd_main < 0) return fail_system(c, "open", c->path_main);
  TRY(wait_lock(c, LOCK_GATE));
  int64_t r = open_gated(c);
  unlock(c, LOCK_GATE);
  c->open = r > 0;
  return r;
}

// The last connection folds the log into the main file and leaves only that file behind.
static int64_t close_last(Conn *c) {
  TRY(write_ready(c));
  if (state_tail(c->state) > LOG_START) TRY(checkpoint(c, 0, 0));
  uint64_t s[STATS];
  TRY(dbl_stats(c->engine, s, STATS));
  if (s[2] - s[1] > s[1] / COMPACT_SHARE) TRY(checkpoint(c, 1, 0));
  else TRY(reset_log(c, 0));
  unlink(c->path_log);
  unlink(c->path_shm);
  return ENGINE_OK;
}

static int64_t close_conn(Conn *c) {
  if (c->writing) {
    rollback(c);
    write_end(c);
  }
  int64_t r = wait_lock(c, LOCK_GATE);
  if (r > 0) {
    if (try_lock(c->fd_main, LOCK_PRESENCE, F_WRLCK)) r = close_last(c);
    // Closing the descriptor drops every lock this connection holds.
  }
  return r;
}

// --- Node-API ------------------------------------------------------------------------------------

static napi_value number(napi_env env, int64_t n) {
  napi_value v;
  napi_create_int64(env, n, &v);
  return v;
}

#define ERROR_TEXT 700

// Writes what went wrong to `text` and returns its code.
static const char *explain(Conn *c, int64_t r, char *text) {
  const char *code = "DEEPBLOOD_IO";
  if (r == ENGINE_TRAP || r == ENGINE_LOST) {
    const char *m = blood_last_trap_msg();
    snprintf(text, ERROR_TEXT, "engine fault: %s", m ? m : "unknown");
    code = "DEEPBLOOD_FAULT";
  } else if (r == E_BUSY) {
    snprintf(text, ERROR_TEXT, "database is busy");
    code = "DEEPBLOOD_BUSY";
  } else if (r == E_CLOSED) {
    snprintf(text, ERROR_TEXT, "database is closed");
    code = "DEEPBLOOD_CLOSED";
  } else if (r == E_FULL) {
    snprintf(text, ERROR_TEXT, "more than %d connections to one database", SLOTS);
    code = "DEEPBLOOD_FULL";
  } else if (r == E_SYSTEM) {
    snprintf(text, ERROR_TEXT, "%s", c->error);
  } else if (r == -2) {
    uint8_t m[512];
    int64_t n = dbl_error(c->engine, m, sizeof m);
    snprintf(text, ERROR_TEXT, "%.*s", n > 1 && n <= (int64_t)sizeof m ? (int)(n - 1) : 0, m);
  } else if (r == -3) {
    snprintf(text, ERROR_TEXT, "%s is damaged or is not a deepblood database", c->path_main ? c->path_main : "file");
    code = "DEEPBLOOD_CORRUPT";
  } else if (r == -5) {
    snprintf(text, ERROR_TEXT, "value is nested too deeply");
    code = "DEEPBLOOD_VALUE";
  } else {
    snprintf(text, ERROR_TEXT, "engine error %lld", (long long)r);
    code = "DEEPBLOOD_INTERNAL";
  }
  return code;
}

static napi_value raise(napi_env env, Conn *c, int64_t r) {
  char text[ERROR_TEXT];
  const char *code = explain(c, r, text);
  napi_throw_error(env, code, text);
  return NULL;
}

#define ARGS(n)                                              \
  size_t argc = n;                                           \
  napi_value argv[n];                                        \
  void *data;                                                \
  napi_get_cb_info(env, info, &argc, argv, NULL, &data)

static uint32_t arg_u32(napi_env env, napi_value v) {
  uint32_t n = 0;
  napi_get_value_uint32(env, v, &n);
  return n;
}

static Conn *arg_conn(napi_env env, void *data, napi_value v) {
  Env *e = data;
  uint32_t i = arg_u32(env, v);
  Conn *c = i < e->count ? e->conns[i] : NULL;
  if (!c || !c->open) {
    raise(env, c, E_CLOSED);
    return NULL;
  }
  return c;
}

typedef struct {
  uint16_t *p;
  size_t n;
  uint16_t small[256];
} Key;

static void key_read(napi_env env, napi_value v, Key *k) {
  k->p = k->small;
  napi_get_value_string_utf16(env, v, k->small, 256, &k->n);
  if (k->n < 255) return;
  napi_get_value_string_utf16(env, v, NULL, 0, &k->n);
  k->p = malloc((k->n + 1) * 2);
  napi_get_value_string_utf16(env, v, k->p, k->n + 1, &k->n);
}

static void key_free(Key *k) {
  if (k->p != k->small) free(k->p);
}

static void free_in(Conn *c) {
  free(c->in);
  c->in = NULL;
  c->in_cap = 0;
}

static size_t text_read(napi_env env, Conn *c, napi_value v) {
  size_t n;
  if (!c->in) {
    c->in = malloc(IN_BUFFER);
    c->in_cap = IN_BUFFER;
  }
  napi_get_value_string_utf8(env, v, (char *)c->in, c->in_cap, &n);
  // A cut can stop up to three bytes early, so that a character is not split.
  if (n + 4 < c->in_cap) return n;
  napi_get_value_string_utf8(env, v, NULL, 0, &n);
  if (n + 5 > c->in_cap) {
    free(c->in);
    c->in_cap = n + n / 2 + 5;
    c->in = malloc(c->in_cap);
  }
  napi_get_value_string_utf8(env, v, (char *)c->in, c->in_cap, &n);
  return n;
}

static void text_done(Conn *c) {
  if (c->in_cap > IN_BUFFER_KEPT) free_in(c);
}

static void set_out(napi_env env, Conn *c, size_t cap) {
  napi_value buffer;
  if (c->out_ref) napi_delete_reference(env, c->out_ref);
  c->out_ref = NULL;
  c->out = NULL;
  c->out_cap = 0;
  if (cap == 0 || napi_create_buffer(env, cap, (void **)&c->out, &buffer) != napi_ok) return;
  c->out_cap = cap;
  napi_create_reference(env, buffer, 1, &c->out_ref);
}

// A read returns the length of its result, or minus that length when the result went to a new,
// larger buffer that JavaScript has to pick up with `buffer`.
static napi_value give(napi_env env, Conn *c, int64_t r) {
  if (r <= 0) return raise(env, c, r);
  uint64_t n = (uint64_t)r - 1;
  if (n <= c->out_cap) return number(env, (int64_t)n);
  set_out(env, c, n + n / 4);
  if (!c->out) return NULL;
  r = dbl_fetch(c->engine, c->out, c->out_cap);
  if (r <= 0) return raise(env, c, r);
  return number(env, -(int64_t)n);
}

// A closed connection to the database at `path`, which it takes over.
static Conn *new_conn(char *path) {
  Conn *c = calloc(1, sizeof *c);
  c->fd_main = c->fd_log = c->fd_shm = -1;
  size_t n = strlen(path);
  c->path_main = path;
  c->path_log = malloc(n + 5);
  c->path_shm = malloc(n + 5);
  snprintf(c->path_log, n + 5, "%s-wal", path);
  snprintf(c->path_shm, n + 5, "%s-shm", path);
  return c;
}

static napi_value Open(napi_env env, napi_callback_info info) {
  ARGS(10);
  Env *e = data;
  size_t n;
  napi_get_value_string_utf8(env, argv[0], NULL, 0, &n);
  char *path = malloc(n + 1);
  napi_get_value_string_utf8(env, argv[0], path, n + 1, &n);
  Conn *c = new_conn(path);
  c->busy_ms = arg_u32(env, argv[1]);
  c->sync = arg_u32(env, argv[2]);
  c->checkpoint_bytes = arg_u32(env, argv[3]);
  c->reclaim_bytes = arg_u32(env, argv[4]);
  c->log_bytes = arg_u32(env, argv[5]);
  c->index_records = arg_u32(env, argv[7]);
  c->index_scans = arg_u32(env, argv[8]);
  c->index_limit = arg_u32(env, argv[9]);
  int64_t r = open_conn(c);
  if (r <= 0) {
    raise(env, c, r);
    release(c);
    free(c);
    return NULL;
  }
  set_out(env, c, arg_u32(env, argv[6]));
  uint32_t i = 0;
  while (i < e->count && e->conns[i]) i++;
  if (i == e->count) {
    e->conns = realloc(e->conns, sizeof(Conn *) * ++e->count);
  }
  e->conns[i] = c;
  return number(env, i);
}

static napi_value Close(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = close_conn(c);
  if (r <= 0) raise(env, c, r);
  set_out(env, c, 0);
  release(c);
  ((Env *)data)->conns[arg_u32(env, argv[0])] = NULL;
  free(c);
  return NULL;
}

static napi_value Buffer(napi_env env, napi_callback_info info) {
  ARGS(2);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  uint32_t resize = arg_u32(env, argv[1]);
  if (resize) set_out(env, c, resize);
  napi_value v = NULL;
  if (c->out_ref) napi_get_reference_value(env, c->out_ref, &v);
  return v;
}

static napi_value Get(napi_env env, napi_callback_info info) {
  ARGS(2);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = read_begin(c);
  if (r > 0) {
    Key k;
    key_read(env, argv[1], &k);
    r = dbl_get(c->engine, c->f, c->f_len, c->w, state_tail(c->state), k.p, k.n, c->out, c->out_cap);
    key_free(&k);
  }
  read_end(c);
  return give(env, c, r);
}

static napi_value Boundary(napi_env env, napi_callback_info info) {
  ARGS(3);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = read_begin(c);
  if (r > 0) {
    Key k;
    key_read(env, argv[1], &k);
    r = dbl_boundary(c->engine, c->f, c->f_len, c->w, state_tail(c->state), k.p, k.n, arg_u32(env, argv[2]), c->out, c->out_cap);
    key_free(&k);
  }
  read_end(c);
  return give(env, c, r);
}

// Returns null when only JavaScript can evaluate the steps.
static napi_value Query(napi_env env, napi_callback_info info) {
  ARGS(3);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = read_begin(c);
  if (r > 0) {
    Key k;
    key_read(env, argv[1], &k);
    size_t n = text_read(env, c, argv[2]);
    r = dbl_query(c->engine, c->f, c->f_len, c->w, state_tail(c->state), k.p, k.n, c->in, n, c->out, c->out_cap);
    text_done(c);
    key_free(&k);
    uint64_t lesson[3] = {0};
    if (r > 0) dbl_lesson(c->engine, lesson, 3);
    if (lesson[0]) atomic_fetch_add(&c->shm->spared[lesson[0] - 1], lesson[1]);
    c->wish = lesson[2];
  }
  read_end(c);
  if (r != ENGINE_UNSUPPORTED) return give(env, c, r);
  napi_value none;
  napi_get_null(env, &none);
  return none;
}

// Whether the last query showed that an index is worth building.
static napi_value Wish(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  napi_value v;
  napi_get_boolean(env, c->wish, &v);
  return v;
}

// Field names of one shape, in a buffer of their own: the caller is decoding the shared one.
static napi_value Shape(napi_env env, napi_callback_info info) {
  ARGS(2);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  uint8_t names[MAX_SHAPE_BYTES];
  int64_t r = dbl_shape(c->engine, arg_u32(env, argv[1]), names, sizeof names);
  if (r <= 0) return raise(env, c, r);
  napi_value v;
  napi_create_buffer_copy(env, (size_t)r - 1, names, NULL, &v);
  return v;
}

static napi_value Begin(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = write_begin(c);
  return r > 0 ? NULL : raise(env, c, r);
}

static napi_value Set(napi_env env, napi_callback_info info) {
  ARGS(3);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  Key k;
  key_read(env, argv[1], &k);
  size_t n = text_read(env, c, argv[2]);
  int64_t r = dbl_set(c->engine, c->f, c->f_len, c->w, state_tail(c->state), k.p, k.n, c->in, n);
  text_done(c);
  key_free(&k);
  return r > 0 ? number(env, r == ENGINE_ANCESTOR) : raise(env, c, r);
}

static napi_value Del(napi_env env, napi_callback_info info) {
  ARGS(2);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  Key k;
  key_read(env, argv[1], &k);
  int64_t r = dbl_del(c->engine, c->f, c->f_len, c->w, state_tail(c->state), k.p, k.n);
  key_free(&k);
  return r > 0 ? number(env, r == ENGINE_ANCESTOR) : raise(env, c, r);
}

static napi_value Split(napi_env env, napi_callback_info info) {
  ARGS(2);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  Key k;
  key_read(env, argv[1], &k);
  int64_t r = dbl_split(c->engine, c->f, c->f_len, c->w, state_tail(c->state), k.p, k.n);
  key_free(&k);
  return r > 0 ? NULL : raise(env, c, r);
}

static napi_value Clear(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = dbl_clear(c->engine, c->f, c->f_len, c->w, state_tail(c->state));
  return r > 0 ? NULL : raise(env, c, r);
}

static napi_value Commit(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = commit(c);
  if (r > 0) write_end(c);
  return r > 0 ? NULL : raise(env, c, r);
}

static napi_value Rollback(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c || !c->writing) return NULL;
  int64_t r = rollback(c);
  if (r <= 0) c->state = 0;
  write_end(c);
  return r > 0 ? NULL : raise(env, c, r);
}

// Drops what the engine holds in memory after a fault and starts again from the files.
static napi_value Reopen(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  if (c->writing) write_end(c);
  read_end(c);
  dbl_close_files(c->files);
  dbl_free(c->engine);
  c->files = 0;
  c->state = 0;
  int64_t r = start_engine(c);
  return r > 0 ? NULL : raise(env, c, r);
}

static napi_value Checkpoint(napi_env env, napi_callback_info info) {
  ARGS(2);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = write_begin(c);
  if (r > 0) {
    uint32_t mode = arg_u32(env, argv[1]);
    if (mode || state_tail(c->state) > LOG_START) r = checkpoint(c, mode, mode ? 0 : c->reclaim_bytes);
    // Packing writes past the old tree; a second pass brings the result to the front of the file.
    if (r > 0 && mode == 2) r = checkpoint(c, 1, 0);
    write_end(c);
  }
  return r > 0 ? NULL : raise(env, c, r);
}

static napi_value Check(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = read_begin(c);
  uint8_t text[256];
  if (r > 0) r = dbl_check(c->engine, c->f, c->f_len, text, sizeof text);
  read_end(c);
  if (r <= 0) return raise(env, c, r);
  napi_value v;
  napi_create_string_utf8(env, (char *)text, (size_t)r - 1, &v);
  return v;
}

typedef struct {
  Conn *c;
  char *to_main, *to_log;
  size_t main_len, log_len;
  char error[512];
  napi_async_work work;
  napi_deferred done;
} Backup;

static bool copy_out(const char *path, const uint8_t *p, size_t n, uint32_t gen, bool is_main) {
  int fd = open(path, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
  if (fd < 0) return false;
  bool ok = write_all(fd, p, n, 0);
  // The other header may already describe a newer tree, whose pieces are not part of this copy.
  static const uint8_t none[HEADER_SLOT];
  if (ok && is_main && n > 0) ok = write_all(fd, none, HEADER_SLOT, (gen + 1) % 2 * HEADER_SLOT);
  if (ok) ok = fsync(fd) == 0;
  int saved = errno;
  close(fd);
  errno = saved;
  return ok;
}

static void backup_run(napi_env env, void *data) {
  (void)env;
  Backup *b = data;
  uint32_t gen = state_gen(b->c->state);
  const char *path = b->to_main;
  bool ok = copy_out(path, b->c->f, b->main_len, gen, true);
  if (ok) ok = copy_out(path = b->to_log, b->c->w, b->log_len, gen, false);
  if (!ok) snprintf(b->error, sizeof b->error, "copy to %s: %s", path, strerror(errno));
}

static void backup_done(napi_env env, napi_status status, void *data) {
  Backup *b = data;
  Slot *slot = &b->c->shm->slots[b->c->slot];
  atomic_store(&slot->reading, 0);
  atomic_store(&slot->pinned, 0);
  napi_value v;
  if (status == napi_ok && !b->error[0]) {
    napi_get_undefined(env, &v);
    napi_resolve_deferred(env, b->done, v);
  } else {
    napi_value code, text;
    napi_create_string_utf8(env, "DEEPBLOOD_IO", NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, b->error, NAPI_AUTO_LENGTH, &text);
    napi_create_error(env, code, text, &v);
    napi_reject_deferred(env, b->done, v);
  }
  napi_delete_async_work(env, b->work);
  free(b->to_main);
  free(b->to_log);
  free(b);
}

// Copies the committed state to another database file and its log, on a worker thread. The
// connection must not be used until the returned promise settles.
static napi_value Copy(napi_env env, napi_callback_info info) {
  ARGS(2);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = write_begin(c);
  if (r <= 0) return raise(env, c, r);
  uint64_t s[STATS];
  r = dbl_stats(c->engine, s, STATS);
  if (r > 0) {
    // Pinned under the writer lock, so no checkpoint can be half way.
    atomic_store(&c->shm->slots[c->slot].pinned, 1);
    atomic_store(&c->shm->slots[c->slot].reading, (uint64_t)state_gen(c->state) + 1);
  }
  write_end(c);
  if (r <= 0) return raise(env, c, r);

  Backup *b = calloc(1, sizeof *b);
  b->c = c;
  b->main_len = state_gen(c->state) ? s[2] : 0;
  b->log_len = state_tail(c->state);
  size_t n;
  napi_get_value_string_utf8(env, argv[1], NULL, 0, &n);
  b->to_main = malloc(n + 1);
  b->to_log = malloc(n + 5);
  napi_get_value_string_utf8(env, argv[1], b->to_main, n + 1, &n);
  snprintf(b->to_log, n + 5, "%s-wal", b->to_main);
  napi_value promise, name;
  napi_create_promise(env, &b->done, &promise);
  napi_create_string_utf8(env, "deepblood:backup", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, backup_run, backup_done, b, &b->work);
  napi_queue_async_work(env, b->work);
  return promise;
}

typedef struct {
  Conn *c;  // a connection of its own: the caller's keeps reading meanwhile
  uint8_t *wish;
  size_t wish_len;
  const char *code;
  char error[ERROR_TEXT];
  napi_async_work work;
  napi_deferred done;
} Build;

static int64_t build_index(Conn *c, const uint8_t *wish, size_t n) {
  TRY(write_begin(c));
  int64_t r = backup_running(c) ? E_BUSY : dbl_ask_index(c->engine, wish, n);
  // Another connection may have built it already.
  if (r == 1) r = checkpoint(c, 0, c->reclaim_bytes);
  write_end(c);
  return r;
}

static void build_run(napi_env env, void *data) {
  (void)env;
  Build *b = data;
  blood_thread_enter();
  int64_t r = open_conn(b->c);
  if (r > 0) {
    r = build_index(b->c, b->wish, b->wish_len);
    int64_t closed = close_conn(b->c);
    if (r > 0) r = closed;
  }
  if (r <= 0) b->code = explain(b->c, r, b->error);
  release(b->c);
  blood_thread_leave();
}

static void build_done(napi_env env, napi_status status, void *data) {
  (void)status;
  Build *b = data;
  napi_value v;
  if (!b->code) {
    napi_get_undefined(env, &v);
    napi_resolve_deferred(env, b->done, v);
  } else {
    napi_value code, text;
    napi_create_string_utf8(env, b->code, NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, b->error, NAPI_AUTO_LENGTH, &text);
    napi_create_error(env, code, text, &v);
    napi_reject_deferred(env, b->done, v);
  }
  napi_delete_async_work(env, b->work);
  free(b->c);
  free(b->wish);
  free(b);
}

// Builds the index that queries of this connection would gain most from, on a worker thread. Writes
// wait for it; reads do not.
static napi_value BuildIndex(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = dbl_take_wish(c->engine, NULL, 0);
  if (r <= 0) return raise(env, c, r);
  c->wish = false;
  if (r == 1) return NULL;
  Build *b = calloc(1, sizeof *b);
  b->wish_len = (size_t)r - 1;
  b->wish = malloc(b->wish_len + 1);
  r = dbl_fetch(c->engine, b->wish, b->wish_len);
  if (r <= 0) {
    free(b->wish);
    free(b);
    return raise(env, c, r);
  }
  b->c = new_conn(strdup(c->path_main));
  b->c->busy_ms = c->busy_ms;
  b->c->sync = c->sync;
  b->c->checkpoint_bytes = c->checkpoint_bytes;
  b->c->reclaim_bytes = c->reclaim_bytes;
  b->c->log_bytes = c->log_bytes;
  b->c->index_records = c->index_records;
  b->c->index_scans = c->index_scans;
  b->c->index_limit = c->index_limit;
  napi_value promise, name;
  napi_create_promise(env, &b->done, &promise);
  napi_create_string_utf8(env, "deepblood:index", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, build_run, build_done, b, &b->work);
  napi_queue_async_work(env, b->work);
  return promise;
}

static napi_value Stats(napi_env env, napi_callback_info info) {
  ARGS(1);
  Conn *c = arg_conn(env, data, argv[0]);
  if (!c) return NULL;
  int64_t r = read_begin(c);
  uint64_t s[STATS];
  if (r > 0) r = dbl_stats(c->engine, s, STATS);
  read_end(c);
  if (r <= 0) return raise(env, c, r);
  napi_value a;
  napi_create_array_with_length(env, STATS, &a);
  for (uint32_t i = 0; i < STATS; i++) napi_set_element(env, a, i, number(env, (int64_t)s[i]));
  return a;
}

static void teardown(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  Env *e = data;
  // Mirrors a process that exits without closing: the next opener recovers from the log.
  for (uint32_t i = 0; i < e->count; i++) {
    if (!e->conns[i]) continue;
    release(e->conns[i]);
    free(e->conns[i]);
  }
  free(e->conns);
  free(e);
  blood_thread_leave();
}

NAPI_MODULE_INIT() {
  blood_thread_enter();
  Env *e = calloc(1, sizeof *e);
  napi_set_instance_data(env, e, teardown, NULL);
  static const struct {
    const char *name;
    napi_callback fn;
  } fns[] = {
      {"open", Open}, {"close", Close}, {"buffer", Buffer}, {"get", Get}, {"boundary", Boundary}, {"query", Query},
      {"shape", Shape}, {"begin", Begin}, {"set", Set}, {"del", Del},
      {"split", Split}, {"clear", Clear}, {"commit", Commit}, {"rollback", Rollback}, {"reopen", Reopen},
      {"wish", Wish}, {"buildIndex", BuildIndex}, {"checkpoint", Checkpoint}, {"stats", Stats}, {"check", Check}, {"copy", Copy},
  };
  for (size_t i = 0; i < sizeof fns / sizeof *fns; i++) {
    napi_value f;
    napi_create_function(env, fns[i].name, NAPI_AUTO_LENGTH, fns[i].fn, e, &f);
    napi_set_named_property(env, exports, fns[i].name, f);
  }
  return exports;
}

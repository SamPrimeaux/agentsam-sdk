// Generated from packages/agentsam-contracts/schemas/runtime-operations.v1.json. Run node scripts/generate-runtime-operations.mjs.

pub const RUNTIME_HEALTH: &str = "runtime.health";
pub const RUNTIME_VERIFY: &str = "runtime.verify";
pub const TERMINAL_EXECUTE: &str = "terminal.execute";
pub const FILESYSTEM_CAPABILITIES: &str = "filesystem.capabilities";
pub const FILESYSTEM_LIST: &str = "filesystem.list";
pub const FILESYSTEM_SEARCH: &str = "filesystem.search";
pub const FILESYSTEM_STAT: &str = "filesystem.stat";
pub const FILESYSTEM_HASH: &str = "filesystem.hash";
pub const FILESYSTEM_PREVIEW: &str = "filesystem.preview";
pub const FILESYSTEM_READ: &str = "filesystem.read";
pub const FILESYSTEM_WRITE: &str = "filesystem.write";
pub const FILESYSTEM_CREATE: &str = "filesystem.create";
pub const FILESYSTEM_PATCH: &str = "filesystem.patch";
pub const FILESYSTEM_RENAME: &str = "filesystem.rename";
pub const FILESYSTEM_REMOVE: &str = "filesystem.remove";
pub const FILESYSTEM_MKDIR: &str = "filesystem.mkdir";
pub const PROCESS_LIST: &str = "process.list";
pub const PROCESS_KILL: &str = "process.kill";
pub const GIT_DISCOVER: &str = "git.discover";
pub const GIT_EXECUTE: &str = "git.execute";
pub const GIT_INSPECT: &str = "git.inspect";
pub const GIT_STATUS: &str = "git.status";
pub const GIT_DIFF: &str = "git.diff";
pub const GIT_LOG: &str = "git.log";
pub const GIT_RESOLVE: &str = "git.resolve";
pub const GIT_REFS: &str = "git.refs";
pub const GIT_BRANCHES: &str = "git.branches";
pub const GIT_WORKTREES: &str = "git.worktrees";
pub const GIT_SHOW: &str = "git.show";
pub const GIT_TREE: &str = "git.tree";
pub const GIT_OBJECT: &str = "git.object";
pub const GIT_INDEX: &str = "git.index";
pub const GIT_REFLOG: &str = "git.reflog";
pub const GIT_BLAME: &str = "git.blame";
pub const GIT_ADD: &str = "git.add";
pub const GIT_COMMIT: &str = "git.commit";
pub const GIT_PUSH: &str = "git.push";
pub const GIT_PULL: &str = "git.pull";
pub const GIT_CHECKOUT: &str = "git.checkout";
pub const GIT_STASH: &str = "git.stash";
pub const GIT_MERGE: &str = "git.merge";
pub const GIT_COMMAND_ADD: &str = "git.command.add";
pub const GIT_COMMAND_AM: &str = "git.command.am";
pub const GIT_COMMAND_ANNOTATE: &str = "git.command.annotate";
pub const GIT_COMMAND_APPLY: &str = "git.command.apply";
pub const GIT_COMMAND_ARCHIMPORT: &str = "git.command.archimport";
pub const GIT_COMMAND_ARCHIVE: &str = "git.command.archive";
pub const GIT_COMMAND_BACKFILL: &str = "git.command.backfill";
pub const GIT_COMMAND_BISECT: &str = "git.command.bisect";
pub const GIT_COMMAND_BLAME: &str = "git.command.blame";
pub const GIT_COMMAND_BRANCH: &str = "git.command.branch";
pub const GIT_COMMAND_BUGREPORT: &str = "git.command.bugreport";
pub const GIT_COMMAND_BUNDLE: &str = "git.command.bundle";
pub const GIT_COMMAND_CAT_FILE: &str = "git.command.cat-file";
pub const GIT_COMMAND_CHECK_ATTR: &str = "git.command.check-attr";
pub const GIT_COMMAND_CHECK_IGNORE: &str = "git.command.check-ignore";
pub const GIT_COMMAND_CHECK_MAILMAP: &str = "git.command.check-mailmap";
pub const GIT_COMMAND_CHECK_REF_FORMAT: &str = "git.command.check-ref-format";
pub const GIT_COMMAND_CHECKOUT: &str = "git.command.checkout";
pub const GIT_COMMAND_CHECKOUT__WORKER: &str = "git.command.checkout--worker";
pub const GIT_COMMAND_CHECKOUT_INDEX: &str = "git.command.checkout-index";
pub const GIT_COMMAND_CHERRY: &str = "git.command.cherry";
pub const GIT_COMMAND_CHERRY_PICK: &str = "git.command.cherry-pick";
pub const GIT_COMMAND_CITOOL: &str = "git.command.citool";
pub const GIT_COMMAND_CLEAN: &str = "git.command.clean";
pub const GIT_COMMAND_CLONE: &str = "git.command.clone";
pub const GIT_COMMAND_COLUMN: &str = "git.command.column";
pub const GIT_COMMAND_COMMIT: &str = "git.command.commit";
pub const GIT_COMMAND_COMMIT_GRAPH: &str = "git.command.commit-graph";
pub const GIT_COMMAND_COMMIT_TREE: &str = "git.command.commit-tree";
pub const GIT_COMMAND_CONFIG: &str = "git.command.config";
pub const GIT_COMMAND_COUNT_OBJECTS: &str = "git.command.count-objects";
pub const GIT_COMMAND_CREDENTIAL: &str = "git.command.credential";
pub const GIT_COMMAND_CREDENTIAL_CACHE: &str = "git.command.credential-cache";
pub const GIT_COMMAND_CREDENTIAL_CACHE__DAEMON: &str = "git.command.credential-cache--daemon";
pub const GIT_COMMAND_CREDENTIAL_STORE: &str = "git.command.credential-store";
pub const GIT_COMMAND_CVSEXPORTCOMMIT: &str = "git.command.cvsexportcommit";
pub const GIT_COMMAND_CVSIMPORT: &str = "git.command.cvsimport";
pub const GIT_COMMAND_CVSSERVER: &str = "git.command.cvsserver";
pub const GIT_COMMAND_DAEMON: &str = "git.command.daemon";
pub const GIT_COMMAND_DESCRIBE: &str = "git.command.describe";
pub const GIT_COMMAND_DIAGNOSE: &str = "git.command.diagnose";
pub const GIT_COMMAND_DIFF: &str = "git.command.diff";
pub const GIT_COMMAND_DIFF_FILES: &str = "git.command.diff-files";
pub const GIT_COMMAND_DIFF_INDEX: &str = "git.command.diff-index";
pub const GIT_COMMAND_DIFF_PAIRS: &str = "git.command.diff-pairs";
pub const GIT_COMMAND_DIFF_TREE: &str = "git.command.diff-tree";
pub const GIT_COMMAND_DIFFTOOL: &str = "git.command.difftool";
pub const GIT_COMMAND_DIFFTOOL__HELPER: &str = "git.command.difftool--helper";
pub const GIT_COMMAND_FAST_EXPORT: &str = "git.command.fast-export";
pub const GIT_COMMAND_FAST_IMPORT: &str = "git.command.fast-import";
pub const GIT_COMMAND_FETCH: &str = "git.command.fetch";
pub const GIT_COMMAND_FETCH_PACK: &str = "git.command.fetch-pack";
pub const GIT_COMMAND_FILTER_BRANCH: &str = "git.command.filter-branch";
pub const GIT_COMMAND_FMT_MERGE_MSG: &str = "git.command.fmt-merge-msg";
pub const GIT_COMMAND_FOR_EACH_REF: &str = "git.command.for-each-ref";
pub const GIT_COMMAND_FOR_EACH_REPO: &str = "git.command.for-each-repo";
pub const GIT_COMMAND_FORMAT_PATCH: &str = "git.command.format-patch";
pub const GIT_COMMAND_FORMAT_REV: &str = "git.command.format-rev";
pub const GIT_COMMAND_FSCK: &str = "git.command.fsck";
pub const GIT_COMMAND_FSCK_OBJECTS: &str = "git.command.fsck-objects";
pub const GIT_COMMAND_FSMONITOR__DAEMON: &str = "git.command.fsmonitor--daemon";
pub const GIT_COMMAND_GC: &str = "git.command.gc";
pub const GIT_COMMAND_GET_TAR_COMMIT_ID: &str = "git.command.get-tar-commit-id";
pub const GIT_COMMAND_GITK: &str = "git.command.gitk";
pub const GIT_COMMAND_GREP: &str = "git.command.grep";
pub const GIT_COMMAND_GUI: &str = "git.command.gui";
pub const GIT_COMMAND_GUI__ASKPASS: &str = "git.command.gui--askpass";
pub const GIT_COMMAND_GUI__ASKYESNO: &str = "git.command.gui--askyesno";
pub const GIT_COMMAND_HASH_OBJECT: &str = "git.command.hash-object";
pub const GIT_COMMAND_HELP: &str = "git.command.help";
pub const GIT_COMMAND_HISTORY: &str = "git.command.history";
pub const GIT_COMMAND_HOOK: &str = "git.command.hook";
pub const GIT_COMMAND_HTTP_BACKEND: &str = "git.command.http-backend";
pub const GIT_COMMAND_HTTP_FETCH: &str = "git.command.http-fetch";
pub const GIT_COMMAND_HTTP_PUSH: &str = "git.command.http-push";
pub const GIT_COMMAND_IMAP_SEND: &str = "git.command.imap-send";
pub const GIT_COMMAND_INDEX_PACK: &str = "git.command.index-pack";
pub const GIT_COMMAND_INIT: &str = "git.command.init";
pub const GIT_COMMAND_INIT_DB: &str = "git.command.init-db";
pub const GIT_COMMAND_INSTAWEB: &str = "git.command.instaweb";
pub const GIT_COMMAND_INTERPRET_TRAILERS: &str = "git.command.interpret-trailers";
pub const GIT_COMMAND_LAST_MODIFIED: &str = "git.command.last-modified";
pub const GIT_COMMAND_LFS: &str = "git.command.lfs";
pub const GIT_COMMAND_LOG: &str = "git.command.log";
pub const GIT_COMMAND_LS_FILES: &str = "git.command.ls-files";
pub const GIT_COMMAND_LS_REMOTE: &str = "git.command.ls-remote";
pub const GIT_COMMAND_LS_TREE: &str = "git.command.ls-tree";
pub const GIT_COMMAND_MAILINFO: &str = "git.command.mailinfo";
pub const GIT_COMMAND_MAILSPLIT: &str = "git.command.mailsplit";
pub const GIT_COMMAND_MAINTENANCE: &str = "git.command.maintenance";
pub const GIT_COMMAND_MERGE: &str = "git.command.merge";
pub const GIT_COMMAND_MERGE_BASE: &str = "git.command.merge-base";
pub const GIT_COMMAND_MERGE_FILE: &str = "git.command.merge-file";
pub const GIT_COMMAND_MERGE_INDEX: &str = "git.command.merge-index";
pub const GIT_COMMAND_MERGE_OCTOPUS: &str = "git.command.merge-octopus";
pub const GIT_COMMAND_MERGE_ONE_FILE: &str = "git.command.merge-one-file";
pub const GIT_COMMAND_MERGE_OURS: &str = "git.command.merge-ours";
pub const GIT_COMMAND_MERGE_RECURSIVE: &str = "git.command.merge-recursive";
pub const GIT_COMMAND_MERGE_RECURSIVE_OURS: &str = "git.command.merge-recursive-ours";
pub const GIT_COMMAND_MERGE_RECURSIVE_THEIRS: &str = "git.command.merge-recursive-theirs";
pub const GIT_COMMAND_MERGE_RESOLVE: &str = "git.command.merge-resolve";
pub const GIT_COMMAND_MERGE_SUBTREE: &str = "git.command.merge-subtree";
pub const GIT_COMMAND_MERGE_TREE: &str = "git.command.merge-tree";
pub const GIT_COMMAND_MERGETOOL: &str = "git.command.mergetool";
pub const GIT_COMMAND_MKTAG: &str = "git.command.mktag";
pub const GIT_COMMAND_MKTREE: &str = "git.command.mktree";
pub const GIT_COMMAND_MULTI_PACK_INDEX: &str = "git.command.multi-pack-index";
pub const GIT_COMMAND_MV: &str = "git.command.mv";
pub const GIT_COMMAND_NAME_REV: &str = "git.command.name-rev";
pub const GIT_COMMAND_NOTES: &str = "git.command.notes";
pub const GIT_COMMAND_P4: &str = "git.command.p4";
pub const GIT_COMMAND_PACK_OBJECTS: &str = "git.command.pack-objects";
pub const GIT_COMMAND_PACK_REDUNDANT: &str = "git.command.pack-redundant";
pub const GIT_COMMAND_PACK_REFS: &str = "git.command.pack-refs";
pub const GIT_COMMAND_PATCH_ID: &str = "git.command.patch-id";
pub const GIT_COMMAND_PICKAXE: &str = "git.command.pickaxe";
pub const GIT_COMMAND_PRUNE: &str = "git.command.prune";
pub const GIT_COMMAND_PRUNE_PACKED: &str = "git.command.prune-packed";
pub const GIT_COMMAND_PULL: &str = "git.command.pull";
pub const GIT_COMMAND_PUSH: &str = "git.command.push";
pub const GIT_COMMAND_QUILTIMPORT: &str = "git.command.quiltimport";
pub const GIT_COMMAND_RANGE_DIFF: &str = "git.command.range-diff";
pub const GIT_COMMAND_READ_TREE: &str = "git.command.read-tree";
pub const GIT_COMMAND_REBASE: &str = "git.command.rebase";
pub const GIT_COMMAND_RECEIVE_PACK: &str = "git.command.receive-pack";
pub const GIT_COMMAND_REFLOG: &str = "git.command.reflog";
pub const GIT_COMMAND_REFS: &str = "git.command.refs";
pub const GIT_COMMAND_REMOTE: &str = "git.command.remote";
pub const GIT_COMMAND_REMOTE_EXT: &str = "git.command.remote-ext";
pub const GIT_COMMAND_REMOTE_FD: &str = "git.command.remote-fd";
pub const GIT_COMMAND_REMOTE_FTP: &str = "git.command.remote-ftp";
pub const GIT_COMMAND_REMOTE_FTPS: &str = "git.command.remote-ftps";
pub const GIT_COMMAND_REMOTE_HTTP: &str = "git.command.remote-http";
pub const GIT_COMMAND_REMOTE_HTTPS: &str = "git.command.remote-https";
pub const GIT_COMMAND_REPACK: &str = "git.command.repack";
pub const GIT_COMMAND_REPLACE: &str = "git.command.replace";
pub const GIT_COMMAND_REPLAY: &str = "git.command.replay";
pub const GIT_COMMAND_REPO: &str = "git.command.repo";
pub const GIT_COMMAND_REQUEST_PULL: &str = "git.command.request-pull";
pub const GIT_COMMAND_RERERE: &str = "git.command.rerere";
pub const GIT_COMMAND_RESET: &str = "git.command.reset";
pub const GIT_COMMAND_RESTORE: &str = "git.command.restore";
pub const GIT_COMMAND_REV_LIST: &str = "git.command.rev-list";
pub const GIT_COMMAND_REV_PARSE: &str = "git.command.rev-parse";
pub const GIT_COMMAND_REVERT: &str = "git.command.revert";
pub const GIT_COMMAND_RM: &str = "git.command.rm";
pub const GIT_COMMAND_SEND_EMAIL: &str = "git.command.send-email";
pub const GIT_COMMAND_SEND_PACK: &str = "git.command.send-pack";
pub const GIT_COMMAND_SH_I18N: &str = "git.command.sh-i18n";
pub const GIT_COMMAND_SH_I18N__ENVSUBST: &str = "git.command.sh-i18n--envsubst";
pub const GIT_COMMAND_SH_SETUP: &str = "git.command.sh-setup";
pub const GIT_COMMAND_SHELL: &str = "git.command.shell";
pub const GIT_COMMAND_SHORTLOG: &str = "git.command.shortlog";
pub const GIT_COMMAND_SHOW: &str = "git.command.show";
pub const GIT_COMMAND_SHOW_BRANCH: &str = "git.command.show-branch";
pub const GIT_COMMAND_SHOW_INDEX: &str = "git.command.show-index";
pub const GIT_COMMAND_SHOW_REF: &str = "git.command.show-ref";
pub const GIT_COMMAND_SPARSE_CHECKOUT: &str = "git.command.sparse-checkout";
pub const GIT_COMMAND_STAGE: &str = "git.command.stage";
pub const GIT_COMMAND_STASH: &str = "git.command.stash";
pub const GIT_COMMAND_STATUS: &str = "git.command.status";
pub const GIT_COMMAND_STRIPSPACE: &str = "git.command.stripspace";
pub const GIT_COMMAND_SUBMODULE: &str = "git.command.submodule";
pub const GIT_COMMAND_SUBMODULE__HELPER: &str = "git.command.submodule--helper";
pub const GIT_COMMAND_SVN: &str = "git.command.svn";
pub const GIT_COMMAND_SWITCH: &str = "git.command.switch";
pub const GIT_COMMAND_SYMBOLIC_REF: &str = "git.command.symbolic-ref";
pub const GIT_COMMAND_TAG: &str = "git.command.tag";
pub const GIT_COMMAND_UNPACK_FILE: &str = "git.command.unpack-file";
pub const GIT_COMMAND_UNPACK_OBJECTS: &str = "git.command.unpack-objects";
pub const GIT_COMMAND_UPDATE_INDEX: &str = "git.command.update-index";
pub const GIT_COMMAND_UPDATE_REF: &str = "git.command.update-ref";
pub const GIT_COMMAND_UPDATE_SERVER_INFO: &str = "git.command.update-server-info";
pub const GIT_COMMAND_UPLOAD_ARCHIVE: &str = "git.command.upload-archive";
pub const GIT_COMMAND_UPLOAD_ARCHIVE__WRITER: &str = "git.command.upload-archive--writer";
pub const GIT_COMMAND_UPLOAD_PACK: &str = "git.command.upload-pack";
pub const GIT_COMMAND_URL_PARSE: &str = "git.command.url-parse";
pub const GIT_COMMAND_VAR: &str = "git.command.var";
pub const GIT_COMMAND_VERIFY_COMMIT: &str = "git.command.verify-commit";
pub const GIT_COMMAND_VERIFY_PACK: &str = "git.command.verify-pack";
pub const GIT_COMMAND_VERIFY_TAG: &str = "git.command.verify-tag";
pub const GIT_COMMAND_VERSION: &str = "git.command.version";
pub const GIT_COMMAND_WEB__BROWSE: &str = "git.command.web--browse";
pub const GIT_COMMAND_WHATCHANGED: &str = "git.command.whatchanged";
pub const GIT_COMMAND_WORKTREE: &str = "git.command.worktree";
pub const GIT_COMMAND_WRITE_TREE: &str = "git.command.write-tree";
pub const TERMINAL_SESSIONS_LIST: &str = "terminal.sessions.list";
pub const TERMINAL_SESSIONS_GET: &str = "terminal.sessions.get";
pub const TERMINAL_SESSIONS_CREATE: &str = "terminal.sessions.create";
pub const TERMINAL_SESSIONS_INPUT: &str = "terminal.sessions.input";
pub const TERMINAL_SESSIONS_OUTPUT: &str = "terminal.sessions.output";
pub const TERMINAL_SESSIONS_SIGNAL: &str = "terminal.sessions.signal";
pub const TERMINAL_SESSIONS_CLOSE: &str = "terminal.sessions.close";
pub const CONTAINER_LIST: &str = "container.list";
pub const CONTAINER_INSPECT: &str = "container.inspect";
pub const CONTAINER_CREATE: &str = "container.create";
pub const CONTAINER_START: &str = "container.start";
pub const CONTAINER_STOP: &str = "container.stop";
pub const CONTAINER_CONNECT: &str = "container.connect";
pub const CONTAINER_DELETE: &str = "container.delete";
pub const CONTAINER_LOGS: &str = "container.logs";
pub const CONTAINER_EXEC: &str = "container.exec";

// Native Git command bindings and shared policy tables.
pub const GIT_BINDINGS: &[(&str, &str)] = &[
    ("git.command.add", "add"),
    ("git.command.am", "am"),
    ("git.command.annotate", "annotate"),
    ("git.command.apply", "apply"),
    ("git.command.archimport", "archimport"),
    ("git.command.archive", "archive"),
    ("git.command.backfill", "backfill"),
    ("git.command.bisect", "bisect"),
    ("git.command.blame", "blame"),
    ("git.command.branch", "branch"),
    ("git.command.bugreport", "bugreport"),
    ("git.command.bundle", "bundle"),
    ("git.command.cat-file", "cat-file"),
    ("git.command.check-attr", "check-attr"),
    ("git.command.check-ignore", "check-ignore"),
    ("git.command.check-mailmap", "check-mailmap"),
    ("git.command.check-ref-format", "check-ref-format"),
    ("git.command.checkout", "checkout"),
    ("git.command.checkout--worker", "checkout--worker"),
    ("git.command.checkout-index", "checkout-index"),
    ("git.command.cherry", "cherry"),
    ("git.command.cherry-pick", "cherry-pick"),
    ("git.command.citool", "citool"),
    ("git.command.clean", "clean"),
    ("git.command.clone", "clone"),
    ("git.command.column", "column"),
    ("git.command.commit", "commit"),
    ("git.command.commit-graph", "commit-graph"),
    ("git.command.commit-tree", "commit-tree"),
    ("git.command.config", "config"),
    ("git.command.count-objects", "count-objects"),
    ("git.command.credential", "credential"),
    ("git.command.credential-cache", "credential-cache"),
    ("git.command.credential-cache--daemon", "credential-cache--daemon"),
    ("git.command.credential-store", "credential-store"),
    ("git.command.cvsexportcommit", "cvsexportcommit"),
    ("git.command.cvsimport", "cvsimport"),
    ("git.command.cvsserver", "cvsserver"),
    ("git.command.daemon", "daemon"),
    ("git.command.describe", "describe"),
    ("git.command.diagnose", "diagnose"),
    ("git.command.diff", "diff"),
    ("git.command.diff-files", "diff-files"),
    ("git.command.diff-index", "diff-index"),
    ("git.command.diff-pairs", "diff-pairs"),
    ("git.command.diff-tree", "diff-tree"),
    ("git.command.difftool", "difftool"),
    ("git.command.difftool--helper", "difftool--helper"),
    ("git.command.fast-export", "fast-export"),
    ("git.command.fast-import", "fast-import"),
    ("git.command.fetch", "fetch"),
    ("git.command.fetch-pack", "fetch-pack"),
    ("git.command.filter-branch", "filter-branch"),
    ("git.command.fmt-merge-msg", "fmt-merge-msg"),
    ("git.command.for-each-ref", "for-each-ref"),
    ("git.command.for-each-repo", "for-each-repo"),
    ("git.command.format-patch", "format-patch"),
    ("git.command.format-rev", "format-rev"),
    ("git.command.fsck", "fsck"),
    ("git.command.fsck-objects", "fsck-objects"),
    ("git.command.fsmonitor--daemon", "fsmonitor--daemon"),
    ("git.command.gc", "gc"),
    ("git.command.get-tar-commit-id", "get-tar-commit-id"),
    ("git.command.gitk", "gitk"),
    ("git.command.grep", "grep"),
    ("git.command.gui", "gui"),
    ("git.command.gui--askpass", "gui--askpass"),
    ("git.command.gui--askyesno", "gui--askyesno"),
    ("git.command.hash-object", "hash-object"),
    ("git.command.help", "help"),
    ("git.command.history", "history"),
    ("git.command.hook", "hook"),
    ("git.command.http-backend", "http-backend"),
    ("git.command.http-fetch", "http-fetch"),
    ("git.command.http-push", "http-push"),
    ("git.command.imap-send", "imap-send"),
    ("git.command.index-pack", "index-pack"),
    ("git.command.init", "init"),
    ("git.command.init-db", "init-db"),
    ("git.command.instaweb", "instaweb"),
    ("git.command.interpret-trailers", "interpret-trailers"),
    ("git.command.last-modified", "last-modified"),
    ("git.command.lfs", "lfs"),
    ("git.command.log", "log"),
    ("git.command.ls-files", "ls-files"),
    ("git.command.ls-remote", "ls-remote"),
    ("git.command.ls-tree", "ls-tree"),
    ("git.command.mailinfo", "mailinfo"),
    ("git.command.mailsplit", "mailsplit"),
    ("git.command.maintenance", "maintenance"),
    ("git.command.merge", "merge"),
    ("git.command.merge-base", "merge-base"),
    ("git.command.merge-file", "merge-file"),
    ("git.command.merge-index", "merge-index"),
    ("git.command.merge-octopus", "merge-octopus"),
    ("git.command.merge-one-file", "merge-one-file"),
    ("git.command.merge-ours", "merge-ours"),
    ("git.command.merge-recursive", "merge-recursive"),
    ("git.command.merge-recursive-ours", "merge-recursive-ours"),
    ("git.command.merge-recursive-theirs", "merge-recursive-theirs"),
    ("git.command.merge-resolve", "merge-resolve"),
    ("git.command.merge-subtree", "merge-subtree"),
    ("git.command.merge-tree", "merge-tree"),
    ("git.command.mergetool", "mergetool"),
    ("git.command.mktag", "mktag"),
    ("git.command.mktree", "mktree"),
    ("git.command.multi-pack-index", "multi-pack-index"),
    ("git.command.mv", "mv"),
    ("git.command.name-rev", "name-rev"),
    ("git.command.notes", "notes"),
    ("git.command.p4", "p4"),
    ("git.command.pack-objects", "pack-objects"),
    ("git.command.pack-redundant", "pack-redundant"),
    ("git.command.pack-refs", "pack-refs"),
    ("git.command.patch-id", "patch-id"),
    ("git.command.pickaxe", "pickaxe"),
    ("git.command.prune", "prune"),
    ("git.command.prune-packed", "prune-packed"),
    ("git.command.pull", "pull"),
    ("git.command.push", "push"),
    ("git.command.quiltimport", "quiltimport"),
    ("git.command.range-diff", "range-diff"),
    ("git.command.read-tree", "read-tree"),
    ("git.command.rebase", "rebase"),
    ("git.command.receive-pack", "receive-pack"),
    ("git.command.reflog", "reflog"),
    ("git.command.refs", "refs"),
    ("git.command.remote", "remote"),
    ("git.command.remote-ext", "remote-ext"),
    ("git.command.remote-fd", "remote-fd"),
    ("git.command.remote-ftp", "remote-ftp"),
    ("git.command.remote-ftps", "remote-ftps"),
    ("git.command.remote-http", "remote-http"),
    ("git.command.remote-https", "remote-https"),
    ("git.command.repack", "repack"),
    ("git.command.replace", "replace"),
    ("git.command.replay", "replay"),
    ("git.command.repo", "repo"),
    ("git.command.request-pull", "request-pull"),
    ("git.command.rerere", "rerere"),
    ("git.command.reset", "reset"),
    ("git.command.restore", "restore"),
    ("git.command.rev-list", "rev-list"),
    ("git.command.rev-parse", "rev-parse"),
    ("git.command.revert", "revert"),
    ("git.command.rm", "rm"),
    ("git.command.send-email", "send-email"),
    ("git.command.send-pack", "send-pack"),
    ("git.command.sh-i18n", "sh-i18n"),
    ("git.command.sh-i18n--envsubst", "sh-i18n--envsubst"),
    ("git.command.sh-setup", "sh-setup"),
    ("git.command.shell", "shell"),
    ("git.command.shortlog", "shortlog"),
    ("git.command.show", "show"),
    ("git.command.show-branch", "show-branch"),
    ("git.command.show-index", "show-index"),
    ("git.command.show-ref", "show-ref"),
    ("git.command.sparse-checkout", "sparse-checkout"),
    ("git.command.stage", "stage"),
    ("git.command.stash", "stash"),
    ("git.command.status", "status"),
    ("git.command.stripspace", "stripspace"),
    ("git.command.submodule", "submodule"),
    ("git.command.submodule--helper", "submodule--helper"),
    ("git.command.svn", "svn"),
    ("git.command.switch", "switch"),
    ("git.command.symbolic-ref", "symbolic-ref"),
    ("git.command.tag", "tag"),
    ("git.command.unpack-file", "unpack-file"),
    ("git.command.unpack-objects", "unpack-objects"),
    ("git.command.update-index", "update-index"),
    ("git.command.update-ref", "update-ref"),
    ("git.command.update-server-info", "update-server-info"),
    ("git.command.upload-archive", "upload-archive"),
    ("git.command.upload-archive--writer", "upload-archive--writer"),
    ("git.command.upload-pack", "upload-pack"),
    ("git.command.url-parse", "url-parse"),
    ("git.command.var", "var"),
    ("git.command.verify-commit", "verify-commit"),
    ("git.command.verify-pack", "verify-pack"),
    ("git.command.verify-tag", "verify-tag"),
    ("git.command.version", "version"),
    ("git.command.web--browse", "web--browse"),
    ("git.command.whatchanged", "whatchanged"),
    ("git.command.worktree", "worktree"),
    ("git.command.write-tree", "write-tree"),
    ("git.add", "add"),
    ("git.commit", "commit"),
    ("git.push", "push"),
    ("git.pull", "pull"),
    ("git.checkout", "checkout"),
    ("git.stash", "stash"),
    ("git.merge", "merge"),
];
pub const GIT_READ_COMMANDS: &[&str] = &["status", "log", "show", "diff", "diff-files", "diff-index", "diff-tree", "rev-list", "rev-parse", "shortlog", "describe", "grep", "blame", "annotate", "ls-files", "ls-tree", "cat-file", "for-each-ref", "show-ref", "name-rev", "merge-base", "count-objects", "fsck", "verify-pack", "verify-commit", "verify-tag", "range-diff", "version", "help", "cherry", "whatchanged", "show-branch", "var", "check-ref-format", "check-attr", "check-ignore", "check-mailmap", "archive", "format-patch", "stripspace", "get-tar-commit-id", "merge-tree"];
pub const GIT_WRITE_COMMANDS: &[&str] = &["add", "rm", "mv", "restore", "commit", "commit-tree", "checkout", "switch", "merge", "rebase", "cherry-pick", "revert", "reset", "apply", "am", "update-index", "update-ref", "symbolic-ref", "mktree", "hash-object", "write-tree", "read-tree", "notes", "init", "gc", "maintenance", "repack", "prune", "pack-objects", "unpack-objects", "index-pack", "bundle", "commit-graph", "multi-pack-index", "worktree", "stash", "branch", "tag", "config", "remote", "sparse-checkout", "submodule", "reflog", "pack-refs", "fast-import", "replace", "bisect", "rerere", "checkout-index", "merge-file", "unpack-file", "update-server-info", "prune-packed", "clean", "credential", "filter-branch", "lfs", "clone", "pull", "fetch"];
pub const GIT_NETWORK_COMMANDS: &[&str] = &["clone", "fetch", "pull", "push", "ls-remote", "fetch-pack", "send-pack"];
pub const GIT_CODE_EXECUTION_COMMANDS: &[&str] = &["filter-branch", "difftool", "mergetool", "daemon", "http-backend", "shell", "instaweb", "for-each-repo", "hook", "remote-ext", "sh-setup", "sh-i18n"];
pub const GIT_TERMINAL_ONLY_COMMANDS: &[&str] = &["difftool", "mergetool", "gui", "citool", "gitk", "instaweb", "send-email", "imap-send", "web--browse"];
pub const GIT_DOMAINS: &[(&str, &[&str])] = &[
    ("Repository lifecycle", &["init", "clone"]),
    ("Configuration", &["config", "help", "version"]),
    ("Working tree", &["status", "add", "rm", "mv", "restore", "clean"]),
    ("Index management", &["update-index", "ls-files", "read-tree", "write-tree", "checkout-index"]),
    ("Change analysis", &["diff", "diff-files", "diff-index", "diff-tree"]),
    ("Commits", &["commit", "commit-tree"]),
    ("Branches", &["branch", "switch", "checkout"]),
    ("References", &["update-ref", "symbolic-ref", "for-each-ref", "show-ref"]),
    ("Tags and annotations", &["tag", "notes"]),
    ("History", &["log", "show", "rev-list", "shortlog", "describe"]),
    ("History integration", &["merge", "rebase", "cherry-pick", "revert"]),
    ("Parallel workspaces", &["worktree", "stash"]),
    ("Search", &["grep", "blame", "bisect"]),
    ("Revision resolution", &["rev-parse", "merge-base", "name-rev"]),
    ("Remote management", &["remote", "ls-remote"]),
    ("Synchronization", &["fetch", "pull", "push"]),
    ("Repository composition", &["submodule", "sparse-checkout"]),
    ("Patch management", &["apply", "am", "format-patch", "range-diff"]),
    ("Object database", &["cat-file", "hash-object", "ls-tree", "mktree"]),
    ("Object transport", &["pack-objects", "unpack-objects", "bundle"]),
    ("Integrity", &["fsck", "verify-pack", "verify-commit", "verify-tag"]),
    ("Recovery", &["reflog", "reset"]),
    ("Maintenance", &["gc", "maintenance", "repack", "prune"]),
    ("Performance", &["commit-graph", "multi-pack-index", "count-objects"]),
    ("Authentication", &["credential"]),
];
pub const GIT_FEATURE_VERSIONS: &[(&str, (u32, u32))] = &[
    ("worktree", (2, 5)),
    ("switchRestore", (2, 23)),
    ("sparseCheckout", (2, 25)),
    ("maintenance", (2, 29)),
    ("commitGraph", (2, 18)),
    ("multiPackIndex", (2, 21)),
    ("partialClone", (2, 22)),
    ("sha256", (2, 29)),
];

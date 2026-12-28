# Generated from packages/agentsam-contracts/schemas/runtime-operations.v1.json. Run node scripts/generate-runtime-operations.mjs.

RUNTIME_HEALTH = "runtime.health"
RUNTIME_VERIFY = "runtime.verify"
TERMINAL_EXECUTE = "terminal.execute"
FILESYSTEM_CAPABILITIES = "filesystem.capabilities"
FILESYSTEM_LIST = "filesystem.list"
FILESYSTEM_SEARCH = "filesystem.search"
FILESYSTEM_STAT = "filesystem.stat"
FILESYSTEM_HASH = "filesystem.hash"
FILESYSTEM_PREVIEW = "filesystem.preview"
FILESYSTEM_READ = "filesystem.read"
FILESYSTEM_WRITE = "filesystem.write"
FILESYSTEM_CREATE = "filesystem.create"
FILESYSTEM_PATCH = "filesystem.patch"
FILESYSTEM_RENAME = "filesystem.rename"
FILESYSTEM_REMOVE = "filesystem.remove"
FILESYSTEM_MKDIR = "filesystem.mkdir"
PROCESS_LIST = "process.list"
PROCESS_KILL = "process.kill"
GIT_DISCOVER = "git.discover"
GIT_EXECUTE = "git.execute"
GIT_INSPECT = "git.inspect"
GIT_STATUS = "git.status"
GIT_DIFF = "git.diff"
GIT_LOG = "git.log"
GIT_RESOLVE = "git.resolve"
GIT_REFS = "git.refs"
GIT_BRANCHES = "git.branches"
GIT_WORKTREES = "git.worktrees"
GIT_SHOW = "git.show"
GIT_TREE = "git.tree"
GIT_OBJECT = "git.object"
GIT_INDEX = "git.index"
GIT_REFLOG = "git.reflog"
GIT_BLAME = "git.blame"
GIT_ADD = "git.add"
GIT_COMMIT = "git.commit"
GIT_PUSH = "git.push"
GIT_PULL = "git.pull"
GIT_CHECKOUT = "git.checkout"
GIT_STASH = "git.stash"
GIT_MERGE = "git.merge"
GIT_COMMAND_ADD = "git.command.add"
GIT_COMMAND_AM = "git.command.am"
GIT_COMMAND_ANNOTATE = "git.command.annotate"
GIT_COMMAND_APPLY = "git.command.apply"
GIT_COMMAND_ARCHIMPORT = "git.command.archimport"
GIT_COMMAND_ARCHIVE = "git.command.archive"
GIT_COMMAND_BACKFILL = "git.command.backfill"
GIT_COMMAND_BISECT = "git.command.bisect"
GIT_COMMAND_BLAME = "git.command.blame"
GIT_COMMAND_BRANCH = "git.command.branch"
GIT_COMMAND_BUGREPORT = "git.command.bugreport"
GIT_COMMAND_BUNDLE = "git.command.bundle"
GIT_COMMAND_CAT_FILE = "git.command.cat-file"
GIT_COMMAND_CHECK_ATTR = "git.command.check-attr"
GIT_COMMAND_CHECK_IGNORE = "git.command.check-ignore"
GIT_COMMAND_CHECK_MAILMAP = "git.command.check-mailmap"
GIT_COMMAND_CHECK_REF_FORMAT = "git.command.check-ref-format"
GIT_COMMAND_CHECKOUT = "git.command.checkout"
GIT_COMMAND_CHECKOUT__WORKER = "git.command.checkout--worker"
GIT_COMMAND_CHECKOUT_INDEX = "git.command.checkout-index"
GIT_COMMAND_CHERRY = "git.command.cherry"
GIT_COMMAND_CHERRY_PICK = "git.command.cherry-pick"
GIT_COMMAND_CITOOL = "git.command.citool"
GIT_COMMAND_CLEAN = "git.command.clean"
GIT_COMMAND_CLONE = "git.command.clone"
GIT_COMMAND_COLUMN = "git.command.column"
GIT_COMMAND_COMMIT = "git.command.commit"
GIT_COMMAND_COMMIT_GRAPH = "git.command.commit-graph"
GIT_COMMAND_COMMIT_TREE = "git.command.commit-tree"
GIT_COMMAND_CONFIG = "git.command.config"
GIT_COMMAND_COUNT_OBJECTS = "git.command.count-objects"
GIT_COMMAND_CREDENTIAL = "git.command.credential"
GIT_COMMAND_CREDENTIAL_CACHE = "git.command.credential-cache"
GIT_COMMAND_CREDENTIAL_CACHE__DAEMON = "git.command.credential-cache--daemon"
GIT_COMMAND_CREDENTIAL_STORE = "git.command.credential-store"
GIT_COMMAND_CVSEXPORTCOMMIT = "git.command.cvsexportcommit"
GIT_COMMAND_CVSIMPORT = "git.command.cvsimport"
GIT_COMMAND_CVSSERVER = "git.command.cvsserver"
GIT_COMMAND_DAEMON = "git.command.daemon"
GIT_COMMAND_DESCRIBE = "git.command.describe"
GIT_COMMAND_DIAGNOSE = "git.command.diagnose"
GIT_COMMAND_DIFF = "git.command.diff"
GIT_COMMAND_DIFF_FILES = "git.command.diff-files"
GIT_COMMAND_DIFF_INDEX = "git.command.diff-index"
GIT_COMMAND_DIFF_PAIRS = "git.command.diff-pairs"
GIT_COMMAND_DIFF_TREE = "git.command.diff-tree"
GIT_COMMAND_DIFFTOOL = "git.command.difftool"
GIT_COMMAND_DIFFTOOL__HELPER = "git.command.difftool--helper"
GIT_COMMAND_FAST_EXPORT = "git.command.fast-export"
GIT_COMMAND_FAST_IMPORT = "git.command.fast-import"
GIT_COMMAND_FETCH = "git.command.fetch"
GIT_COMMAND_FETCH_PACK = "git.command.fetch-pack"
GIT_COMMAND_FILTER_BRANCH = "git.command.filter-branch"
GIT_COMMAND_FMT_MERGE_MSG = "git.command.fmt-merge-msg"
GIT_COMMAND_FOR_EACH_REF = "git.command.for-each-ref"
GIT_COMMAND_FOR_EACH_REPO = "git.command.for-each-repo"
GIT_COMMAND_FORMAT_PATCH = "git.command.format-patch"
GIT_COMMAND_FORMAT_REV = "git.command.format-rev"
GIT_COMMAND_FSCK = "git.command.fsck"
GIT_COMMAND_FSCK_OBJECTS = "git.command.fsck-objects"
GIT_COMMAND_FSMONITOR__DAEMON = "git.command.fsmonitor--daemon"
GIT_COMMAND_GC = "git.command.gc"
GIT_COMMAND_GET_TAR_COMMIT_ID = "git.command.get-tar-commit-id"
GIT_COMMAND_GITK = "git.command.gitk"
GIT_COMMAND_GREP = "git.command.grep"
GIT_COMMAND_GUI = "git.command.gui"
GIT_COMMAND_GUI__ASKPASS = "git.command.gui--askpass"
GIT_COMMAND_GUI__ASKYESNO = "git.command.gui--askyesno"
GIT_COMMAND_HASH_OBJECT = "git.command.hash-object"
GIT_COMMAND_HELP = "git.command.help"
GIT_COMMAND_HISTORY = "git.command.history"
GIT_COMMAND_HOOK = "git.command.hook"
GIT_COMMAND_HTTP_BACKEND = "git.command.http-backend"
GIT_COMMAND_HTTP_FETCH = "git.command.http-fetch"
GIT_COMMAND_HTTP_PUSH = "git.command.http-push"
GIT_COMMAND_IMAP_SEND = "git.command.imap-send"
GIT_COMMAND_INDEX_PACK = "git.command.index-pack"
GIT_COMMAND_INIT = "git.command.init"
GIT_COMMAND_INIT_DB = "git.command.init-db"
GIT_COMMAND_INSTAWEB = "git.command.instaweb"
GIT_COMMAND_INTERPRET_TRAILERS = "git.command.interpret-trailers"
GIT_COMMAND_LAST_MODIFIED = "git.command.last-modified"
GIT_COMMAND_LFS = "git.command.lfs"
GIT_COMMAND_LOG = "git.command.log"
GIT_COMMAND_LS_FILES = "git.command.ls-files"
GIT_COMMAND_LS_REMOTE = "git.command.ls-remote"
GIT_COMMAND_LS_TREE = "git.command.ls-tree"
GIT_COMMAND_MAILINFO = "git.command.mailinfo"
GIT_COMMAND_MAILSPLIT = "git.command.mailsplit"
GIT_COMMAND_MAINTENANCE = "git.command.maintenance"
GIT_COMMAND_MERGE = "git.command.merge"
GIT_COMMAND_MERGE_BASE = "git.command.merge-base"
GIT_COMMAND_MERGE_FILE = "git.command.merge-file"
GIT_COMMAND_MERGE_INDEX = "git.command.merge-index"
GIT_COMMAND_MERGE_OCTOPUS = "git.command.merge-octopus"
GIT_COMMAND_MERGE_ONE_FILE = "git.command.merge-one-file"
GIT_COMMAND_MERGE_OURS = "git.command.merge-ours"
GIT_COMMAND_MERGE_RECURSIVE = "git.command.merge-recursive"
GIT_COMMAND_MERGE_RECURSIVE_OURS = "git.command.merge-recursive-ours"
GIT_COMMAND_MERGE_RECURSIVE_THEIRS = "git.command.merge-recursive-theirs"
GIT_COMMAND_MERGE_RESOLVE = "git.command.merge-resolve"
GIT_COMMAND_MERGE_SUBTREE = "git.command.merge-subtree"
GIT_COMMAND_MERGE_TREE = "git.command.merge-tree"
GIT_COMMAND_MERGETOOL = "git.command.mergetool"
GIT_COMMAND_MKTAG = "git.command.mktag"
GIT_COMMAND_MKTREE = "git.command.mktree"
GIT_COMMAND_MULTI_PACK_INDEX = "git.command.multi-pack-index"
GIT_COMMAND_MV = "git.command.mv"
GIT_COMMAND_NAME_REV = "git.command.name-rev"
GIT_COMMAND_NOTES = "git.command.notes"
GIT_COMMAND_P4 = "git.command.p4"
GIT_COMMAND_PACK_OBJECTS = "git.command.pack-objects"
GIT_COMMAND_PACK_REDUNDANT = "git.command.pack-redundant"
GIT_COMMAND_PACK_REFS = "git.command.pack-refs"
GIT_COMMAND_PATCH_ID = "git.command.patch-id"
GIT_COMMAND_PICKAXE = "git.command.pickaxe"
GIT_COMMAND_PRUNE = "git.command.prune"
GIT_COMMAND_PRUNE_PACKED = "git.command.prune-packed"
GIT_COMMAND_PULL = "git.command.pull"
GIT_COMMAND_PUSH = "git.command.push"
GIT_COMMAND_QUILTIMPORT = "git.command.quiltimport"
GIT_COMMAND_RANGE_DIFF = "git.command.range-diff"
GIT_COMMAND_READ_TREE = "git.command.read-tree"
GIT_COMMAND_REBASE = "git.command.rebase"
GIT_COMMAND_RECEIVE_PACK = "git.command.receive-pack"
GIT_COMMAND_REFLOG = "git.command.reflog"
GIT_COMMAND_REFS = "git.command.refs"
GIT_COMMAND_REMOTE = "git.command.remote"
GIT_COMMAND_REMOTE_EXT = "git.command.remote-ext"
GIT_COMMAND_REMOTE_FD = "git.command.remote-fd"
GIT_COMMAND_REMOTE_FTP = "git.command.remote-ftp"
GIT_COMMAND_REMOTE_FTPS = "git.command.remote-ftps"
GIT_COMMAND_REMOTE_HTTP = "git.command.remote-http"
GIT_COMMAND_REMOTE_HTTPS = "git.command.remote-https"
GIT_COMMAND_REPACK = "git.command.repack"
GIT_COMMAND_REPLACE = "git.command.replace"
GIT_COMMAND_REPLAY = "git.command.replay"
GIT_COMMAND_REPO = "git.command.repo"
GIT_COMMAND_REQUEST_PULL = "git.command.request-pull"
GIT_COMMAND_RERERE = "git.command.rerere"
GIT_COMMAND_RESET = "git.command.reset"
GIT_COMMAND_RESTORE = "git.command.restore"
GIT_COMMAND_REV_LIST = "git.command.rev-list"
GIT_COMMAND_REV_PARSE = "git.command.rev-parse"
GIT_COMMAND_REVERT = "git.command.revert"
GIT_COMMAND_RM = "git.command.rm"
GIT_COMMAND_SEND_EMAIL = "git.command.send-email"
GIT_COMMAND_SEND_PACK = "git.command.send-pack"
GIT_COMMAND_SH_I18N = "git.command.sh-i18n"
GIT_COMMAND_SH_I18N__ENVSUBST = "git.command.sh-i18n--envsubst"
GIT_COMMAND_SH_SETUP = "git.command.sh-setup"
GIT_COMMAND_SHELL = "git.command.shell"
GIT_COMMAND_SHORTLOG = "git.command.shortlog"
GIT_COMMAND_SHOW = "git.command.show"
GIT_COMMAND_SHOW_BRANCH = "git.command.show-branch"
GIT_COMMAND_SHOW_INDEX = "git.command.show-index"
GIT_COMMAND_SHOW_REF = "git.command.show-ref"
GIT_COMMAND_SPARSE_CHECKOUT = "git.command.sparse-checkout"
GIT_COMMAND_STAGE = "git.command.stage"
GIT_COMMAND_STASH = "git.command.stash"
GIT_COMMAND_STATUS = "git.command.status"
GIT_COMMAND_STRIPSPACE = "git.command.stripspace"
GIT_COMMAND_SUBMODULE = "git.command.submodule"
GIT_COMMAND_SUBMODULE__HELPER = "git.command.submodule--helper"
GIT_COMMAND_SVN = "git.command.svn"
GIT_COMMAND_SWITCH = "git.command.switch"
GIT_COMMAND_SYMBOLIC_REF = "git.command.symbolic-ref"
GIT_COMMAND_TAG = "git.command.tag"
GIT_COMMAND_UNPACK_FILE = "git.command.unpack-file"
GIT_COMMAND_UNPACK_OBJECTS = "git.command.unpack-objects"
GIT_COMMAND_UPDATE_INDEX = "git.command.update-index"
GIT_COMMAND_UPDATE_REF = "git.command.update-ref"
GIT_COMMAND_UPDATE_SERVER_INFO = "git.command.update-server-info"
GIT_COMMAND_UPLOAD_ARCHIVE = "git.command.upload-archive"
GIT_COMMAND_UPLOAD_ARCHIVE__WRITER = "git.command.upload-archive--writer"
GIT_COMMAND_UPLOAD_PACK = "git.command.upload-pack"
GIT_COMMAND_URL_PARSE = "git.command.url-parse"
GIT_COMMAND_VAR = "git.command.var"
GIT_COMMAND_VERIFY_COMMIT = "git.command.verify-commit"
GIT_COMMAND_VERIFY_PACK = "git.command.verify-pack"
GIT_COMMAND_VERIFY_TAG = "git.command.verify-tag"
GIT_COMMAND_VERSION = "git.command.version"
GIT_COMMAND_WEB__BROWSE = "git.command.web--browse"
GIT_COMMAND_WHATCHANGED = "git.command.whatchanged"
GIT_COMMAND_WORKTREE = "git.command.worktree"
GIT_COMMAND_WRITE_TREE = "git.command.write-tree"
TERMINAL_SESSIONS_LIST = "terminal.sessions.list"
TERMINAL_SESSIONS_GET = "terminal.sessions.get"
TERMINAL_SESSIONS_CREATE = "terminal.sessions.create"
TERMINAL_SESSIONS_INPUT = "terminal.sessions.input"
TERMINAL_SESSIONS_OUTPUT = "terminal.sessions.output"
TERMINAL_SESSIONS_SIGNAL = "terminal.sessions.signal"
TERMINAL_SESSIONS_CLOSE = "terminal.sessions.close"
CONTAINER_LIST = "container.list"
CONTAINER_INSPECT = "container.inspect"
CONTAINER_CREATE = "container.create"
CONTAINER_START = "container.start"
CONTAINER_STOP = "container.stop"
CONTAINER_CONNECT = "container.connect"
CONTAINER_DELETE = "container.delete"
CONTAINER_LOGS = "container.logs"
CONTAINER_EXEC = "container.exec"

GIT_BINDINGS = {
    "git.command.add": "add",
    "git.command.am": "am",
    "git.command.annotate": "annotate",
    "git.command.apply": "apply",
    "git.command.archimport": "archimport",
    "git.command.archive": "archive",
    "git.command.backfill": "backfill",
    "git.command.bisect": "bisect",
    "git.command.blame": "blame",
    "git.command.branch": "branch",
    "git.command.bugreport": "bugreport",
    "git.command.bundle": "bundle",
    "git.command.cat-file": "cat-file",
    "git.command.check-attr": "check-attr",
    "git.command.check-ignore": "check-ignore",
    "git.command.check-mailmap": "check-mailmap",
    "git.command.check-ref-format": "check-ref-format",
    "git.command.checkout": "checkout",
    "git.command.checkout--worker": "checkout--worker",
    "git.command.checkout-index": "checkout-index",
    "git.command.cherry": "cherry",
    "git.command.cherry-pick": "cherry-pick",
    "git.command.citool": "citool",
    "git.command.clean": "clean",
    "git.command.clone": "clone",
    "git.command.column": "column",
    "git.command.commit": "commit",
    "git.command.commit-graph": "commit-graph",
    "git.command.commit-tree": "commit-tree",
    "git.command.config": "config",
    "git.command.count-objects": "count-objects",
    "git.command.credential": "credential",
    "git.command.credential-cache": "credential-cache",
    "git.command.credential-cache--daemon": "credential-cache--daemon",
    "git.command.credential-store": "credential-store",
    "git.command.cvsexportcommit": "cvsexportcommit",
    "git.command.cvsimport": "cvsimport",
    "git.command.cvsserver": "cvsserver",
    "git.command.daemon": "daemon",
    "git.command.describe": "describe",
    "git.command.diagnose": "diagnose",
    "git.command.diff": "diff",
    "git.command.diff-files": "diff-files",
    "git.command.diff-index": "diff-index",
    "git.command.diff-pairs": "diff-pairs",
    "git.command.diff-tree": "diff-tree",
    "git.command.difftool": "difftool",
    "git.command.difftool--helper": "difftool--helper",
    "git.command.fast-export": "fast-export",
    "git.command.fast-import": "fast-import",
    "git.command.fetch": "fetch",
    "git.command.fetch-pack": "fetch-pack",
    "git.command.filter-branch": "filter-branch",
    "git.command.fmt-merge-msg": "fmt-merge-msg",
    "git.command.for-each-ref": "for-each-ref",
    "git.command.for-each-repo": "for-each-repo",
    "git.command.format-patch": "format-patch",
    "git.command.format-rev": "format-rev",
    "git.command.fsck": "fsck",
    "git.command.fsck-objects": "fsck-objects",
    "git.command.fsmonitor--daemon": "fsmonitor--daemon",
    "git.command.gc": "gc",
    "git.command.get-tar-commit-id": "get-tar-commit-id",
    "git.command.gitk": "gitk",
    "git.command.grep": "grep",
    "git.command.gui": "gui",
    "git.command.gui--askpass": "gui--askpass",
    "git.command.gui--askyesno": "gui--askyesno",
    "git.command.hash-object": "hash-object",
    "git.command.help": "help",
    "git.command.history": "history",
    "git.command.hook": "hook",
    "git.command.http-backend": "http-backend",
    "git.command.http-fetch": "http-fetch",
    "git.command.http-push": "http-push",
    "git.command.imap-send": "imap-send",
    "git.command.index-pack": "index-pack",
    "git.command.init": "init",
    "git.command.init-db": "init-db",
    "git.command.instaweb": "instaweb",
    "git.command.interpret-trailers": "interpret-trailers",
    "git.command.last-modified": "last-modified",
    "git.command.lfs": "lfs",
    "git.command.log": "log",
    "git.command.ls-files": "ls-files",
    "git.command.ls-remote": "ls-remote",
    "git.command.ls-tree": "ls-tree",
    "git.command.mailinfo": "mailinfo",
    "git.command.mailsplit": "mailsplit",
    "git.command.maintenance": "maintenance",
    "git.command.merge": "merge",
    "git.command.merge-base": "merge-base",
    "git.command.merge-file": "merge-file",
    "git.command.merge-index": "merge-index",
    "git.command.merge-octopus": "merge-octopus",
    "git.command.merge-one-file": "merge-one-file",
    "git.command.merge-ours": "merge-ours",
    "git.command.merge-recursive": "merge-recursive",
    "git.command.merge-recursive-ours": "merge-recursive-ours",
    "git.command.merge-recursive-theirs": "merge-recursive-theirs",
    "git.command.merge-resolve": "merge-resolve",
    "git.command.merge-subtree": "merge-subtree",
    "git.command.merge-tree": "merge-tree",
    "git.command.mergetool": "mergetool",
    "git.command.mktag": "mktag",
    "git.command.mktree": "mktree",
    "git.command.multi-pack-index": "multi-pack-index",
    "git.command.mv": "mv",
    "git.command.name-rev": "name-rev",
    "git.command.notes": "notes",
    "git.command.p4": "p4",
    "git.command.pack-objects": "pack-objects",
    "git.command.pack-redundant": "pack-redundant",
    "git.command.pack-refs": "pack-refs",
    "git.command.patch-id": "patch-id",
    "git.command.pickaxe": "pickaxe",
    "git.command.prune": "prune",
    "git.command.prune-packed": "prune-packed",
    "git.command.pull": "pull",
    "git.command.push": "push",
    "git.command.quiltimport": "quiltimport",
    "git.command.range-diff": "range-diff",
    "git.command.read-tree": "read-tree",
    "git.command.rebase": "rebase",
    "git.command.receive-pack": "receive-pack",
    "git.command.reflog": "reflog",
    "git.command.refs": "refs",
    "git.command.remote": "remote",
    "git.command.remote-ext": "remote-ext",
    "git.command.remote-fd": "remote-fd",
    "git.command.remote-ftp": "remote-ftp",
    "git.command.remote-ftps": "remote-ftps",
    "git.command.remote-http": "remote-http",
    "git.command.remote-https": "remote-https",
    "git.command.repack": "repack",
    "git.command.replace": "replace",
    "git.command.replay": "replay",
    "git.command.repo": "repo",
    "git.command.request-pull": "request-pull",
    "git.command.rerere": "rerere",
    "git.command.reset": "reset",
    "git.command.restore": "restore",
    "git.command.rev-list": "rev-list",
    "git.command.rev-parse": "rev-parse",
    "git.command.revert": "revert",
    "git.command.rm": "rm",
    "git.command.send-email": "send-email",
    "git.command.send-pack": "send-pack",
    "git.command.sh-i18n": "sh-i18n",
    "git.command.sh-i18n--envsubst": "sh-i18n--envsubst",
    "git.command.sh-setup": "sh-setup",
    "git.command.shell": "shell",
    "git.command.shortlog": "shortlog",
    "git.command.show": "show",
    "git.command.show-branch": "show-branch",
    "git.command.show-index": "show-index",
    "git.command.show-ref": "show-ref",
    "git.command.sparse-checkout": "sparse-checkout",
    "git.command.stage": "stage",
    "git.command.stash": "stash",
    "git.command.status": "status",
    "git.command.stripspace": "stripspace",
    "git.command.submodule": "submodule",
    "git.command.submodule--helper": "submodule--helper",
    "git.command.svn": "svn",
    "git.command.switch": "switch",
    "git.command.symbolic-ref": "symbolic-ref",
    "git.command.tag": "tag",
    "git.command.unpack-file": "unpack-file",
    "git.command.unpack-objects": "unpack-objects",
    "git.command.update-index": "update-index",
    "git.command.update-ref": "update-ref",
    "git.command.update-server-info": "update-server-info",
    "git.command.upload-archive": "upload-archive",
    "git.command.upload-archive--writer": "upload-archive--writer",
    "git.command.upload-pack": "upload-pack",
    "git.command.url-parse": "url-parse",
    "git.command.var": "var",
    "git.command.verify-commit": "verify-commit",
    "git.command.verify-pack": "verify-pack",
    "git.command.verify-tag": "verify-tag",
    "git.command.version": "version",
    "git.command.web--browse": "web--browse",
    "git.command.whatchanged": "whatchanged",
    "git.command.worktree": "worktree",
    "git.command.write-tree": "write-tree",
    "git.add": "add",
    "git.commit": "commit",
    "git.push": "push",
    "git.pull": "pull",
    "git.checkout": "checkout",
    "git.stash": "stash",
    "git.merge": "merge"
}
GIT_POLICY = {
    "readCommands": [
        "status",
        "log",
        "show",
        "diff",
        "diff-files",
        "diff-index",
        "diff-tree",
        "rev-list",
        "rev-parse",
        "shortlog",
        "describe",
        "grep",
        "blame",
        "annotate",
        "ls-files",
        "ls-tree",
        "cat-file",
        "for-each-ref",
        "show-ref",
        "name-rev",
        "merge-base",
        "count-objects",
        "fsck",
        "verify-pack",
        "verify-commit",
        "verify-tag",
        "range-diff",
        "version",
        "help",
        "cherry",
        "whatchanged",
        "show-branch",
        "var",
        "check-ref-format",
        "check-attr",
        "check-ignore",
        "check-mailmap",
        "archive",
        "format-patch",
        "stripspace",
        "get-tar-commit-id",
        "merge-tree"
    ],
    "writeCommands": [
        "add",
        "rm",
        "mv",
        "restore",
        "commit",
        "commit-tree",
        "checkout",
        "switch",
        "merge",
        "rebase",
        "cherry-pick",
        "revert",
        "reset",
        "apply",
        "am",
        "update-index",
        "update-ref",
        "symbolic-ref",
        "mktree",
        "hash-object",
        "write-tree",
        "read-tree",
        "notes",
        "init",
        "gc",
        "maintenance",
        "repack",
        "prune",
        "pack-objects",
        "unpack-objects",
        "index-pack",
        "bundle",
        "commit-graph",
        "multi-pack-index",
        "worktree",
        "stash",
        "branch",
        "tag",
        "config",
        "remote",
        "sparse-checkout",
        "submodule",
        "reflog",
        "pack-refs",
        "fast-import",
        "replace",
        "bisect",
        "rerere",
        "checkout-index",
        "merge-file",
        "unpack-file",
        "update-server-info",
        "prune-packed",
        "clean",
        "credential",
        "filter-branch",
        "lfs",
        "clone",
        "pull",
        "fetch"
    ],
    "networkCommands": [
        "clone",
        "fetch",
        "pull",
        "push",
        "ls-remote",
        "fetch-pack",
        "send-pack"
    ],
    "codeExecutionCommands": [
        "filter-branch",
        "difftool",
        "mergetool",
        "daemon",
        "http-backend",
        "shell",
        "instaweb",
        "for-each-repo",
        "hook",
        "remote-ext",
        "sh-setup",
        "sh-i18n"
    ],
    "terminalOnlyCommands": [
        "difftool",
        "mergetool",
        "gui",
        "citool",
        "gitk",
        "instaweb",
        "send-email",
        "imap-send",
        "web--browse"
    ]
}
GIT_DOMAINS = [
    {
        "name": "Repository lifecycle",
        "commands": [
            "init",
            "clone"
        ]
    },
    {
        "name": "Configuration",
        "commands": [
            "config",
            "help",
            "version"
        ]
    },
    {
        "name": "Working tree",
        "commands": [
            "status",
            "add",
            "rm",
            "mv",
            "restore",
            "clean"
        ]
    },
    {
        "name": "Index management",
        "commands": [
            "update-index",
            "ls-files",
            "read-tree",
            "write-tree",
            "checkout-index"
        ]
    },
    {
        "name": "Change analysis",
        "commands": [
            "diff",
            "diff-files",
            "diff-index",
            "diff-tree"
        ]
    },
    {
        "name": "Commits",
        "commands": [
            "commit",
            "commit-tree"
        ]
    },
    {
        "name": "Branches",
        "commands": [
            "branch",
            "switch",
            "checkout"
        ]
    },
    {
        "name": "References",
        "commands": [
            "update-ref",
            "symbolic-ref",
            "for-each-ref",
            "show-ref"
        ]
    },
    {
        "name": "Tags and annotations",
        "commands": [
            "tag",
            "notes"
        ]
    },
    {
        "name": "History",
        "commands": [
            "log",
            "show",
            "rev-list",
            "shortlog",
            "describe"
        ]
    },
    {
        "name": "History integration",
        "commands": [
            "merge",
            "rebase",
            "cherry-pick",
            "revert"
        ]
    },
    {
        "name": "Parallel workspaces",
        "commands": [
            "worktree",
            "stash"
        ]
    },
    {
        "name": "Search",
        "commands": [
            "grep",
            "blame",
            "bisect"
        ]
    },
    {
        "name": "Revision resolution",
        "commands": [
            "rev-parse",
            "merge-base",
            "name-rev"
        ]
    },
    {
        "name": "Remote management",
        "commands": [
            "remote",
            "ls-remote"
        ]
    },
    {
        "name": "Synchronization",
        "commands": [
            "fetch",
            "pull",
            "push"
        ]
    },
    {
        "name": "Repository composition",
        "commands": [
            "submodule",
            "sparse-checkout"
        ]
    },
    {
        "name": "Patch management",
        "commands": [
            "apply",
            "am",
            "format-patch",
            "range-diff"
        ]
    },
    {
        "name": "Object database",
        "commands": [
            "cat-file",
            "hash-object",
            "ls-tree",
            "mktree"
        ]
    },
    {
        "name": "Object transport",
        "commands": [
            "pack-objects",
            "unpack-objects",
            "bundle"
        ]
    },
    {
        "name": "Integrity",
        "commands": [
            "fsck",
            "verify-pack",
            "verify-commit",
            "verify-tag"
        ]
    },
    {
        "name": "Recovery",
        "commands": [
            "reflog",
            "reset"
        ]
    },
    {
        "name": "Maintenance",
        "commands": [
            "gc",
            "maintenance",
            "repack",
            "prune"
        ]
    },
    {
        "name": "Performance",
        "commands": [
            "commit-graph",
            "multi-pack-index",
            "count-objects"
        ]
    },
    {
        "name": "Authentication",
        "commands": [
            "credential"
        ]
    }
]
GIT_FEATURE_VERSIONS = {
    "worktree": [
        2,
        5
    ],
    "switchRestore": [
        2,
        23
    ],
    "sparseCheckout": [
        2,
        25
    ],
    "maintenance": [
        2,
        29
    ],
    "commitGraph": [
        2,
        18
    ],
    "multiPackIndex": [
        2,
        21
    ],
    "partialClone": [
        2,
        22
    ],
    "sha256": [
        2,
        29
    ]
}

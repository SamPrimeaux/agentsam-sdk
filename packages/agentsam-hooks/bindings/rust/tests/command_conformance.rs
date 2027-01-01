use agentsam_hooks::{CommandOptions, Envelope, Invocation, Runtime, EVENTS};
use serde_json::{json, Map, Value};
use std::path::Path;
use std::time::{Duration, Instant};

#[test]
fn lifecycle_matches_canonical_schema() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let schema_name = "agentsam.hook.v1.schema.json";
    let source = manifest
        .join("../../../../protocol/hooks")
        .join(schema_name);
    let packaged = manifest.join("../../protocol").join(schema_name);
    // Repository and npm source distributions have the canonical schema. A
    // standalone crates.io artifact has no enclosing monorepo; it still runs
    // the portable command fixtures and exercises the event locally.
    if source.exists() || packaged.exists() {
        let schema: Value = serde_json::from_str(
            &std::fs::read_to_string(if source.exists() { source } else { packaged }).unwrap(),
        )
        .unwrap();
        assert_eq!(json!(EVENTS), schema["properties"]["hook"]["enum"]);
    } else {
        assert!(
            manifest.join(".cargo_vcs_info.json").is_file(),
            "canonical schema missing outside a packaged Rust crate"
        );
        assert!(EVENTS.contains(&"platform_event"));
        eprintln!("canonical schema comparison is a repository/npm distribution gate");
    }
    assert!(Envelope::new("platform_event", ".", Invocation::default(), Map::new()).is_ok());
}

#[cfg(unix)]
fn options(script: &str, limit: usize) -> CommandOptions {
    CommandOptions {
        command: "/bin/sh".into(),
        args: vec!["-c".into(), script.into()],
        cwd: None,
        env: Default::default(),
        inherit_environment: false,
        max_output_bytes: limit,
    }
}

#[cfg(unix)]
fn envelope(input: Map<String, Value>) -> Envelope {
    Envelope::new("pre_tool_use", ".", Invocation::default(), input).unwrap()
}

#[cfg(unix)]
#[test]
fn shared_command_fixtures() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("fixtures/command-conformance.json")).unwrap();
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let timeout = Duration::from_millis(case["timeout_ms"].as_u64().unwrap());
        let handler = options(
            case["script"].as_str().unwrap(),
            case["max_output_bytes"].as_u64().unwrap() as usize,
        )
        .handler_with_timeout(timeout);
        let started = Instant::now();
        let result = handler(&envelope(Map::new()));
        if let Some(error) = case["error"].as_str() {
            assert!(
                result.unwrap_err().message.starts_with(error),
                "{id}: expected {error}"
            );
        } else {
            assert_eq!(
                serde_json::to_value(result.unwrap()).unwrap(),
                case["output"],
                "{id}"
            );
        }
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "{id}: took {:?}",
            started.elapsed()
        );
    }
}

#[cfg(unix)]
#[test]
fn deadline_covers_blocked_stdin_and_inherited_pipes() {
    let input = json!({"large": "x".repeat(2_000_000)})
        .as_object()
        .unwrap()
        .clone();
    let timeout = Duration::from_millis(200);
    for (script, data) in [
        ("exec sleep 6", input),
        ("cat >/dev/null; sleep 6 & wait", Map::new()),
        ("cat >/dev/null; sleep 6 & exit 0", Map::new()),
    ] {
        let started = Instant::now();
        let error =
            options(script, 4096).handler_with_timeout(timeout)(&envelope(data)).unwrap_err();
        assert!(
            error.message.starts_with("hook_command_timeout"),
            "{script}: {error}"
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{script}: {:?}",
            started.elapsed()
        );
    }
}

#[cfg(unix)]
#[test]
fn command_errors_are_value_free_and_fail_closed() {
    let mut runtime = Runtime::new();
    runtime
        .register(
            "pre_tool_use",
            options(
                "cat >/dev/null; printf '%s' 'private-fixture-value' >&2; exit 9",
                4096,
            )
            .definition("protect", Duration::from_secs(2)),
        )
        .unwrap();
    let result = runtime
        .dispatch("pre_tool_use", ".", Invocation::default(), Map::new())
        .unwrap();
    assert_eq!(result.output.permission_decision.as_deref(), Some("deny"));
    let receipt = serde_json::to_value(&result.receipts[0]).unwrap();
    assert_eq!(receipt["error"]["reason"], "hook_command_exit_nonzero");
    assert_eq!(receipt["error"]["failure_behavior"], "fail_closed");
    assert!(!receipt.to_string().contains("private-fixture-value"));
}

#[cfg(unix)]
#[test]
fn validates_limits_before_exec_and_inherits_only_explicit_environment() {
    let result = options("exit 99", 16_777_217).handler()(&envelope(Map::new())).unwrap_err();
    assert_eq!(result.message, "invalid_hook_command_output_limit");
    let result =
        options("exit 99", 4096).handler_with_timeout(Duration::ZERO)(&envelope(Map::new()))
            .unwrap_err();
    assert_eq!(result.message, "invalid_hook_command_timeout");
    let mut command = options(
        "cat >/dev/null; test \"$AGENTSAM_FIXTURE\" = passed && printf '%s' '{}'",
        4096,
    );
    command
        .env
        .insert("AGENTSAM_FIXTURE".into(), "passed".into());
    assert!(command.handler()(&envelope(Map::new())).unwrap().is_some());
}

#[cfg(unix)]
#[test]
fn deadline_terminates_descendants_in_the_command_group() {
    let unique = format!(
        "agentsam-hook-fixture-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let marker = std::env::temp_dir().join(unique);
    let mut command = options(
        "cat >/dev/null; (sleep 1; printf leaked > \"$AGENTSAM_TEST_MARKER\") & wait",
        4096,
    );
    command.env.insert(
        "AGENTSAM_TEST_MARKER".into(),
        marker.to_string_lossy().into_owned(),
    );
    let error = command.handler_with_timeout(Duration::from_millis(150))(&envelope(Map::new()))
        .unwrap_err();
    assert!(error.message.starts_with("hook_command_timeout"));
    std::thread::sleep(Duration::from_millis(1100));
    let leaked = marker.exists();
    if leaked {
        let _ = std::fs::remove_file(&marker);
    }
    assert!(!leaked, "a timed-out command descendant survived");
}

use agentsam_hooks::{Definition, HookError, Invocation, Output, Runtime};
use serde_json::{json, Value};
use std::sync::Arc;

#[test]
fn shared_runtime_fixtures() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("fixtures/runtime-conformance.json")).unwrap();
    let mut failures = Vec::new();
    for case in cases {
        let event = case["event"].as_str().unwrap();
        let id = case["id"].as_str().unwrap();
        let mut runtime = Runtime::new();
        let fixture = case.clone();
        runtime.register(event, Definition::new(id, Arc::new(move |_| {
            if let Some(error) = fixture["error"].as_str() {
                return Err(HookError::new(error));
            }
            Ok(Some(serde_json::from_value::<Output>(fixture["output"].clone()).unwrap()))
        }))).unwrap();
        let result = runtime.dispatch(event, ".", serde_json::from_value::<Invocation>(case["invocation"].clone()).unwrap(), case["input"].as_object().unwrap().clone()).unwrap();
        let receipt = serde_json::to_value(&result.receipts[0]).unwrap();
        let mut actual = json!({"output":result.output,"status":receipt["status"],"invocation":receipt["invocation"]});
        if case["expected"].get("side_effect_state").is_some() {
            actual["side_effect_state"] = receipt["error"]["side_effect_state"].clone();
        }
        if actual != case["expected"] { failures.push(format!("{id}: expected {}, got {actual}", case["expected"])); }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

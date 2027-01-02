//! The one method table. `initialize`, the JSON Schema and the TypeScript
//! bindings are all derived from it, so they cannot drift apart.
use serde_json::{json, Value};

/// (method, params TypeScript type, result TypeScript type)
const METHODS: &[(&str, &str, &str)] = &[
    ("initialize", "NoParams", "InitializeResult"),
    ("mcpServerStatus/list", "NoParams", "McpServerStatusResult"),
    ("config/mcpServer/reload", "NoParams", "McpServerStatusResult"),
    ("mcp/tools/list", "McpToolsListParams", "McpToolsListResult"),
    ("mcp/tools/call", "McpToolsCallParams", "McpToolsCallResult"),
    ("thread/start", "ThreadStartParams", "ThreadResult"),
    ("thread/resume", "ThreadParams", "ThreadResult"),
    ("thread/read", "ThreadParams", "ThreadResult"),
    ("thread/list", "ThreadListParams", "ThreadListResult"),
    ("thread/name/set", "ThreadNameParams", "NoParams"),
    ("thread/archive", "ThreadParams", "NoParams"),
    ("tool/discover", "ToolDiscoverParams", "ToolResult"),
    ("tool/call", "ToolCallParams", "ToolResult"),
];

/// (notification or server request, params type)
const SERVER_MESSAGES: &[(&str, &str)] = &[];

pub fn method_names() -> Vec<&'static str> {
    METHODS.iter().map(|m| m.0).collect()
}

fn definitions() -> Value {
    let mut all = native_definitions();
    if let (Some(all), Value::Object(threads)) = (all.as_object_mut(), thread_definitions()) {
        all.extend(threads);
    }
    all
}

fn thread_definitions() -> Value {
    let s = json!({"type":"string"});
    let any = json!({"type":"object"});
    let object = |required: &[&str], properties: Value| {
        json!({"type":"object","required":required,"properties":properties})
    };
    json!({
        "ToolDiscoverParams": object(&[], json!({"query":s,"pluginKey":s})),
        "ToolCallParams": object(&["toolKey"], json!({"toolKey":s,"arguments":any,"approvalId":s,"threadId":s})),
        "ToolResult": any,
        "ThreadStartParams": object(&[], json!({"name":s,"model":s})),
        "ThreadParams": object(&["threadId"], json!({"threadId":s})),
        "ThreadResult": object(&["thread"], json!({"thread":any})),
        "ThreadListParams": object(&[], json!({"limit":{"type":"integer"},"archived":{"type":"boolean"},"cursor":any})),
        "ThreadListResult": object(&["data"], json!({"data":{"type":"array","items":any},"nextCursor":{}})),
        "ThreadNameParams": object(&["threadId","name"], json!({"threadId":s,"name":s}))
    })
}

fn native_definitions() -> Value {
    let credential = json!({"type":"object","additionalProperties":false,"required":["resource","bearer"],
        "properties":{"resource":{"type":"string"},"bearer":{"type":"string"}}});
    let object = |required: &[&str], properties: Value| {
        json!({"type":"object","additionalProperties":false,"required":required,"properties":properties})
    };
    json!({
        "NoParams": object(&[], json!({})),
        "InitializeResult": {"type":"object","required":["protocol","version","methods","transport"],
            "properties":{"protocol":{"type":"string"},"version":{"type":"string"},
            "methods":{"type":"array","items":{"type":"string"}},"transport":{"type":"string"},
            "toolListStreaming":{"type":"boolean"},"pid":{"type":"integer"}}},
        "McpServerStatusResult": {"type":"object","required":["servers"],
            "properties":{"servers":{"type":"array","items":{"type":"object"}}}},
        "McpToolsListParams": object(&["url"], json!({"url":{"type":"string"},"credential":credential,
            "timeout_ms":{"type":"integer","minimum":1,"maximum":super::MAX_DISCOVERY_MS},
            "stream_pages":{"type":"boolean"}})),
        "McpToolsListResult": {"type":"object","required":["transport"],
            "properties":{"transport":{"type":"string"},"tools":{"type":"array","items":{"type":"object"}},
            "streamed":{"type":"boolean"},"count":{"type":"integer"}}},
        "McpToolsCallParams": object(&["url","name","arguments","timeout_ms"], json!({"url":{"type":"string"},
            "name":{"type":"string"},"arguments":{"type":"object"},"credential":credential,
            "timeout_ms":{"type":"integer","minimum":1,"maximum":super::MAX_TOOL_MS}})),
        "McpToolsCallResult": {"type":"object","required":["transport","tool_result"],
            "properties":{"transport":{"type":"string"},"tool_result":{}}},
    })
}

pub fn json_schema() -> Value {
    let messages: serde_json::Map<String, Value> = SERVER_MESSAGES
        .iter()
        .map(|(name, params)| {
            (name.to_string(), json!({"params":{"$ref":format!("#/$defs/{params}")}}))
        })
        .collect();
    let methods: serde_json::Map<String, Value> = METHODS
        .iter()
        .map(|(name, params, result)| {
            (name.to_string(), json!({
                "params":{"$ref":format!("#/$defs/{params}")},
                "result":{"$ref":format!("#/$defs/{result}")}}))
        })
        .collect();
    json!({"$schema":"https://json-schema.org/draft/2020-12/schema","title":super::PROTOCOL,
        "methods":methods,"serverMessages":messages,"$defs":definitions()})
}

fn ts_type(schema: &Value) -> String {
    match schema["type"].as_str() {
        Some("string") => "string".into(),
        Some("integer") => "number".into(),
        Some("boolean") => "boolean".into(),
        Some("array") => format!("Array<{}>", ts_type(&schema["items"])),
        Some("object") => {
            let Some(properties) = schema["properties"].as_object() else {
                return "Record<string, unknown>".into();
            };
            if properties.is_empty() {
                return "Record<string, never>".into();
            }
            let required = schema["required"].as_array().cloned().unwrap_or_default();
            let fields: Vec<String> = properties
                .iter()
                .map(|(key, value)| {
                    let mark = if required.iter().any(|r| r == key) { "" } else { "?" };
                    format!("{key}{mark}: {}", ts_type(value))
                })
                .collect();
            format!("{{ {} }}", fields.join("; "))
        }
        _ => "unknown".into(),
    }
}

pub fn typescript() -> String {
    let mut out = format!(
        "// Generated by `agentsam app-server generate-ts`. Do not edit.\nexport const PROTOCOL = \"{}\";\n\n",
        super::PROTOCOL
    );
    if let Some(definitions) = definitions().as_object() {
        for (name, schema) in definitions {
            out.push_str(&format!("export type {name} = {};\n", ts_type(schema)));
        }
    }
    out.push_str("\nexport interface Methods {\n");
    for (name, params, result) in METHODS.iter() {
        out.push_str(&format!("  \"{name}\": {{ params: {params}; result: {result} }};\n"));
    }
    out.push_str("}\n\nexport interface ServerMessages {\n");
    for (name, params) in SERVER_MESSAGES {
        out.push_str(&format!("  \"{name}\": {params};\n"));
    }
    out.push_str("}\n");
    out
}

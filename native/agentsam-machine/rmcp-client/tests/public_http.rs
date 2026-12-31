use agentsam_rmcp_client::{discover_bound_tools, discover_public_tools};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use url::Url;

fn serve_request(mut stream: TcpStream, expected_bearer: Option<&str>) {
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut reader = BufReader::new(&stream);
    let mut first = String::new();
    reader.read_line(&mut first).unwrap();
    let mut len = 0;
    let mut authorization = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("content-length") {
                len = value.trim().parse::<usize>().unwrap();
            }
            if key.eq_ignore_ascii_case("authorization") {
                authorization = Some(value.trim().to_owned());
            }
        }
    }
    assert_eq!(
        authorization.as_deref(),
        expected_bearer,
        "request must carry only the explicitly selected credential"
    );
    let mut bytes = vec![0; len];
    reader.read_exact(&mut bytes).unwrap();
    drop(reader);
    let (status, body) = if first.starts_with("POST ") {
        let input: Value = serde_json::from_slice(&bytes).unwrap();
        if input["method"] == "initialize" {
            // Model legacy Streamable HTTP servers that reject a discover-only
            // protocol version in an initialize request.
            assert_eq!(input["params"]["protocolVersion"], "2025-11-25");
        }
        match input["method"].as_str() {
            Some("initialize") => ("200 OK", json!({"jsonrpc":"2.0","id":input["id"],"result":{
                "protocolVersion":input["params"]["protocolVersion"],
                "capabilities":{"tools":{}},
                "serverInfo":{"name":"fixture","version":"1"}
            }}).to_string()),
            Some("tools/list") => ("200 OK", json!({"jsonrpc":"2.0","id":input["id"],"result":{
                "tools":[{"name":"fixture_read","description":"Read fixture","inputSchema":{"type":"object"}}]
            }}).to_string()),
            Some("notifications/initialized") => ("202 Accepted", String::new()),
            _ => ("400 Bad Request", String::new()),
        }
    } else {
        ("405 Method Not Allowed", String::new())
    };
    write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
}

async fn discover_with_fixture(token: Option<&'static str>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = Url::parse(&format!("http://{}/mcp", listener.local_addr().unwrap())).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let worker_stop = stop.clone();
    let expected = token.map(|token| format!("Bearer {token}"));
    let worker = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !worker_stop.load(Ordering::Relaxed) && Instant::now() < deadline {
            match listener.accept() {
                Ok((stream, _)) => serve_request(stream, expected.as_deref()),
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(err) => panic!("{err}"),
            }
        }
    });
    let result = match token {
        Some(token) => discover_bound_tools(&url, &url, token, Duration::from_secs(5)).await,
        None => discover_public_tools(&url, Duration::from_secs(5)).await,
    };
    stop.store(true, Ordering::Relaxed);
    worker.join().unwrap();
    let tools = result.expect("real MCP initialization and tools/list");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].name, "fixture_read");
}

#[tokio::test]
async fn discovers_tools_via_real_streamable_http_handshake() {
    discover_with_fixture(None).await;
}

#[tokio::test]
async fn discovers_tools_with_exactly_bound_host_credential() {
    discover_with_fixture(Some("fixture-host-token")).await;
}

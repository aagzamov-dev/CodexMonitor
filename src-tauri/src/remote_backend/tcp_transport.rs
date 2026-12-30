use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::{tcp::OwnedReadHalf, tcp::OwnedWriteHalf, TcpStream};

use super::protocol::{build_request_line, parse_incoming_line, IncomingMessage};
use super::RemoteTransportConfig;

pub(super) struct TcpTransport;

impl TcpTransport {
    pub(super) async fn connect(
        config: RemoteTransportConfig,
    ) -> Result<(Lines<BufReader<OwnedReadHalf>>, OwnedWriteHalf), String> {
        let RemoteTransportConfig { host, auth_token } = config;
        let stream = TcpStream::connect(&host)
            .await
            .map_err(|err| format!("Failed to connect to remote backend at {host}: {err}"))?;
        let _ = stream.set_nodelay(true);
        let (reader, mut writer) = stream.into_split();
        let mut lines = BufReader::new(reader).lines();

        if let Some(token) = auth_token {
            let mut request = build_request_line(0, "auth", json!({ "token": token }))?;
            request.push('\n');
            writer
                .write_all(request.as_bytes())
                .await
                .map_err(|err| format!("Failed to authenticate remote backend: {err}"))?;
            loop {
                let line = lines
                    .next_line()
                    .await
                    .map_err(|err| format!("Failed to authenticate remote backend: {err}"))?
                    .ok_or_else(|| {
                        "remote backend disconnected during authentication".to_string()
                    })?;
                if let Some(IncomingMessage::Response { id: 0, payload }) =
                    parse_incoming_line(&line)
                {
                    payload?;
                    break;
                }
            }
        }

        Ok((lines, writer))
    }
}

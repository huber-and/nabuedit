// Copyright 2027 Andreas Huber
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// Author: Andreas Huber

//! `nabuedit --log -`: carries the lines from the standard input of the command to the running app.
//!
//! The command waits at an address that only this user can use: a socket in the private exchange folder, on Windows a
//! named pipe. The app learns the address from the request and connects. So no line touches the disk, and there is no port.
//!
//! The app begins with one byte. Then the command sends pieces, each with its length in front, and an empty one at the
//! end of its input. The app closes the connection when the tab is closed, or after the last piece, and the command ends.

use std::collections::{HashMap, VecDeque};
use std::future::pending;
use std::io::{Error, Read, Result};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::State;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::time::timeout;

use crate::cli::START_TIMEOUT;
use crate::kube_logs::Lines;

/// On Windows others may open the pipe for reading, but not for writing. So nothing is sent before this has come.
const HELLO: u8 = b'h';
const PIECE: usize = 64 * 1024;
/// So much may be on its way to the page. Then the command has to wait, and with it the program that writes, so that a
/// flood of lines does not pile up in the memory.
const MAX_UNREAD: usize = 4 * 1024 * 1024;

#[cfg(unix)]
mod place {
    use std::io::Result;
    use std::path::PathBuf;
    use tokio::net::{UnixListener, UnixStream};

    use crate::cli::{exchange_dir, make_private};

    pub struct Place {
        listener: UnixListener,
        path: PathBuf,
    }

    impl Place {
        pub fn new() -> Result<Self> {
            use std::sync::atomic::{AtomicU32, Ordering};
            static COUNT: AtomicU32 = AtomicU32::new(0);
            make_private(&exchange_dir())?;
            let number = COUNT.fetch_add(1, Ordering::Relaxed);
            let path = exchange_dir().join(format!("{}-{number}.socket", std::process::id()));
            // Left by an earlier process with the same number.
            let _ = std::fs::remove_file(&path);
            let listener = UnixListener::bind(&path)?;
            Ok(Self { listener, path })
        }

        pub fn address(&self) -> String {
            self.path.to_string_lossy().into_owned()
        }

        pub async fn accept(self) -> Result<UnixStream> {
            Ok(self.listener.accept().await?.0)
        }
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }

    pub async fn connect(address: &str) -> Result<UnixStream> {
        UnixStream::connect(address).await
    }
}

#[cfg(windows)]
mod place {
    use std::io::Result;
    use tokio::net::windows::named_pipe::{
        ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
    };

    pub struct Place {
        pipe: NamedPipeServer,
        address: String,
    }

    impl Place {
        pub fn new() -> Result<Self> {
            use std::sync::atomic::{AtomicU32, Ordering};
            static COUNT: AtomicU32 = AtomicU32::new(0);
            let number = COUNT.fetch_add(1, Ordering::Relaxed);
            let address = format!(r"\\.\pipe\nabuedit-{}-{number}", std::process::id());
            let pipe = ServerOptions::new()
                // Fails if somebody else already waits under this name.
                .first_pipe_instance(true)
                .max_instances(1)
                .create(&address)?;
            Ok(Self { pipe, address })
        }

        pub fn address(&self) -> String {
            self.address.clone()
        }

        pub async fn accept(self) -> Result<NamedPipeServer> {
            self.pipe.connect().await?;
            Ok(self.pipe)
        }
    }

    pub async fn connect(address: &str) -> Result<NamedPipeClient> {
        ClientOptions::new().open(address)
    }
}

/// The side of the command. `announce` tells the app the address. Returns once the app has closed the connection.
pub fn serve(
    input: impl Read + Send + 'static,
    announce: impl FnOnce(String) -> Result<()>,
) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        let place = place::Place::new()?;
        announce(place.address())?;
        let connection = timeout(START_TIMEOUT, async {
            let mut connection = place.accept().await?;
            match connection.read_u8().await? {
                HELLO => Ok(connection),
                _ => Err(Error::other("this is not NabuEdit")),
            }
        });
        let connection = connection
            .await
            .map_err(|_| Error::other("NabuEdit did not answer"))??;
        send(input, connection).await;
        Ok(())
    })
}

async fn send(mut input: impl Read + Send + 'static, connection: impl AsyncRead + AsyncWrite) {
    let (pieces, mut next) = mpsc::channel::<Vec<u8>>(4);
    // Reading cannot be interrupted. The thread ends with the process.
    std::thread::spawn(move || {
        let mut buffer = vec![0; PIECE];
        loop {
            match input.read(&mut buffer) {
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => (),
                Ok(count) if count > 0 => {
                    if pieces.blocking_send(buffer[..count].to_vec()).is_err() {
                        return;
                    }
                }
                _ => return,
            }
        }
    });
    let (mut reader, mut writer) = tokio::io::split(connection);
    let sent = async {
        while let Some(piece) = next.recv().await {
            writer.write_u32(piece.len() as u32).await?;
            writer.write_all(&piece).await?;
            writer.flush().await?;
        }
        writer.write_u32(0).await?;
        writer.flush().await?;
        // The app closes the connection once it has read everything.
        pending::<Result<()>>().await
    };
    // Nothing comes from the app any more, so this only ends with the connection.
    let closed = reader.read_u8();
    tokio::select! {
        _ = sent => (),
        _ = closed => (),
    }
}

/// What the page tells a connection.
enum Order<T> {
    /// It wants the lines now.
    Follow(T),
    /// It has dealt with so many more texts.
    ReadOn(usize),
}

/// The connections of the app by their address. A connection ends when its sender is dropped.
#[derive(Default)]
pub struct Streams(Mutex<HashMap<String, mpsc::UnboundedSender<Order<Channel<Value>>>>>);

impl Streams {
    /// Connects at once, so that the command knows it was heard, even while the page still asks the user something.
    /// The lines wait in the command until the page wants them.
    pub fn connect(&self, address: String) {
        let (sender, receiver) = mpsc::unbounded_channel();
        self.0.lock().unwrap().insert(address.clone(), sender);
        tauri::async_runtime::spawn(receive(address, receiver, |channel, event| {
            channel.send(event).is_ok()
        }));
    }
}

async fn receive<T>(
    address: String,
    mut receiver: mpsc::UnboundedReceiver<Order<T>>,
    send: impl Fn(&T, Value) -> bool,
) {
    let connection = async {
        let mut connection = place::connect(&address).await?;
        connection.write_u8(HELLO).await?;
        connection.flush().await?;
        Ok::<_, Error>(connection)
    };
    let connection = timeout(Duration::from_secs(5), connection).await;
    let Some(Order::Follow(page)) = receiver.recv().await else {
        return;
    };
    let mut connection = match connection {
        Ok(Ok(connection)) => connection,
        Ok(Err(error)) => {
            send(&page, json!({ "end": error.to_string() }));
            return;
        }
        Err(_) => {
            send(&page, json!({ "end": "the command did not answer" }));
            return;
        }
    };
    let mut lines = Lines::default();
    // The sizes of the texts the page has not dealt with yet.
    let mut unread = VecDeque::new();
    // Reading a piece must go on where it was, so it is not started again after an order.
    let (pieces, mut next) = mpsc::channel(1);
    let reading = async move {
        while let Some(piece) = read_piece(&mut connection).await {
            if pieces.send(piece).await.is_err() {
                break;
            }
        }
        // Tells that there are no more. The connection stays open until the page has everything.
        drop(pieces);
        pending::<()>().await;
    };
    tokio::pin!(reading);
    loop {
        let piece = tokio::select! {
            order = receiver.recv() => match order {
                Some(Order::ReadOn(count)) => {
                    unread.drain(..count.min(unread.len()));
                    continue;
                }
                // The tab was closed.
                _ => return,
            },
            piece = next.recv(), if unread.iter().sum::<usize>() < MAX_UNREAD => piece,
            _ = &mut reading => return,
        };
        // Without an end when the command was killed, which makes no difference here.
        let Some(piece) = piece else { break };
        if let Some(text) = lines.add(&piece) {
            unread.push_back(text.len());
            if !send(&page, json!({ "text": text })) {
                return;
            }
        }
    }
    if let Some(text) = lines.rest() {
        send(&page, json!({ "text": text }));
    }
    send(&page, json!({ "end": null }));
}

async fn read_piece(connection: &mut (impl AsyncRead + Unpin)) -> Option<Vec<u8>> {
    let length = connection.read_u32().await.ok()? as usize;
    if length == 0 || length > PIECE {
        return None;
    }
    let mut piece = vec![0; length];
    connection.read_exact(&mut piece).await.ok()?;
    Some(piece)
}

/// Sends `{text}` with complete lines as they come, and `{end}` with a problem or null after the last one.
#[tauri::command]
pub fn follow_stream(
    streams: State<Streams>,
    address: String,
    channel: Channel<Value>,
) -> std::result::Result<(), String> {
    let streams = streams.0.lock().unwrap();
    let sent = streams
        .get(&address)
        .map(|sender| sender.send(Order::Follow(channel)));
    match sent {
        Some(Ok(())) => Ok(()),
        _ => Err("the log has ended".into()),
    }
}

/// The page has dealt with so many more texts.
#[tauri::command]
pub fn read_on(streams: State<Streams>, address: String, count: usize) {
    if let Some(sender) = streams.0.lock().unwrap().get(&address) {
        let _ = sender.send(Order::ReadOn(count));
    }
}

/// Lets the command return.
#[tauri::command]
pub fn close_stream(streams: State<Streams>, address: String) {
    streams.0.lock().unwrap().remove(&address);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc as std_mpsc;
    use std::thread;

    /// An input that stays open until its sender is dropped.
    struct Input(std_mpsc::Receiver<Vec<u8>>);
    impl Read for Input {
        fn read(&mut self, buffer: &mut [u8]) -> Result<usize> {
            let piece = self.0.recv().unwrap_or_default();
            buffer[..piece.len()].copy_from_slice(&piece);
            Ok(piece.len())
        }
    }

    struct Connected {
        input: std_mpsc::Sender<Vec<u8>>,
        events: std_mpsc::Receiver<Value>,
        page: mpsc::UnboundedSender<Order<()>>,
        command: thread::JoinHandle<Result<()>>,
        address: String,
    }

    fn connected() -> Connected {
        let (input, source) = std_mpsc::channel();
        let (events, received) = std_mpsc::channel();
        let (page, orders) = mpsc::unbounded_channel();
        let (tell, address) = std_mpsc::channel();
        let command = thread::spawn(move || {
            serve(Input(source), |address| {
                tell.send(address).unwrap();
                Ok(())
            })
        });
        let address: String = address.recv().unwrap();
        let wanted = address.clone();
        thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(receive(wanted, orders, move |_, event| {
                events.send(event).is_ok()
            }));
        });
        Connected {
            input,
            events: received,
            page,
            command,
            address,
        }
    }

    const SOON: Duration = Duration::from_secs(10);

    #[test]
    fn brings_every_line_and_ends_with_the_input() {
        let it = connected();
        it.input.send(b"a\n\xc3".to_vec()).unwrap();
        it.page.send(Order::Follow(())).unwrap();
        assert_eq!(
            it.events.recv_timeout(SOON).unwrap(),
            json!({"text": "a\n"})
        );
        it.input.send(b"\xa4\n".to_vec()).unwrap();
        assert_eq!(
            it.events.recv_timeout(SOON).unwrap(),
            json!({"text": "\u{e4}\n"})
        );
        // Far more than fits into the connection at once.
        let line = [vec![b'x'; 30_000], b"\n".to_vec()].concat();
        for _ in 0..200 {
            it.input.send(line.clone()).unwrap();
        }
        it.input.send(b"end".to_vec()).unwrap();
        drop(it.input);
        let mut text = String::new();
        loop {
            let event = it.events.recv_timeout(SOON).unwrap();
            match event["text"].as_str() {
                Some(more) => {
                    text += more;
                    // Nobody listens any more after the last one.
                    it.page.send(Order::ReadOn(1)).ok();
                }
                None => {
                    assert_eq!(event, json!({"end": null}));
                    break;
                }
            }
        }
        assert_eq!(text.len(), 200 * line.len() + 3);
        assert!(text.ends_with("x\nend"));
        it.command.join().unwrap().unwrap();
        #[cfg(unix)]
        assert!(!std::path::Path::new(&it.address).exists());
    }

    #[test]
    fn waits_for_a_page_that_is_behind() {
        let it = connected();
        it.page.send(Order::Follow(())).unwrap();
        let line = [vec![b'x'; 60_000], b"\n".to_vec()].concat();
        for _ in 0..300 {
            it.input.send(line.clone()).unwrap();
        }
        drop(it.input);
        let pause = Duration::from_millis(500);
        let mut texts = 0;
        while it.events.recv_timeout(pause).is_ok() {
            texts += 1;
        }
        assert_eq!(texts, MAX_UNREAD.div_ceil(line.len()));
        // Goes on as soon as the page does, up to the end.
        it.page.send(Order::ReadOn(texts)).unwrap();
        let mut ended = false;
        while let Ok(event) = it.events.recv_timeout(pause) {
            ended = event.get("end").is_some();
            texts += usize::from(!ended);
            it.page.send(Order::ReadOn(1)).ok();
        }
        assert_eq!((texts, ended), (300, true));
        it.command.join().unwrap().unwrap();
    }

    #[test]
    fn lets_the_command_return_when_the_tab_is_closed() {
        for read in [false, true] {
            let it = connected();
            it.input.send(b"a\n".to_vec()).unwrap();
            if read {
                it.page.send(Order::Follow(())).unwrap();
                it.events.recv_timeout(SOON).unwrap();
            }
            drop(it.page);
            it.command.join().unwrap().unwrap();
        }
    }

    #[test]
    fn says_when_nobody_waits_at_the_address() {
        let (page, orders) = mpsc::unbounded_channel();
        page.send(Order::Follow(())).unwrap();
        let (events, received) = std_mpsc::channel();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(receive("/no/such/place".into(), orders, |_, event| {
            events.send(event).is_ok()
        }));
        assert!(received.recv().unwrap()["end"].is_string());
    }
}

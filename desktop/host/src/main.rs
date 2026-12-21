//! `pinrail-host`: runs the terminals of the agents Pinrail starts, in a
//! process that outlives the app.

fn main() -> std::process::ExitCode {
    cli::main()
}

mod cli {
    use std::path::PathBuf;
    use std::process::ExitCode;
    use std::time::Duration;

    use pinrail_host::client::Client;
    use pinrail_host::frame::{self, Frame};
    #[cfg(unix)]
    use pinrail_host::launch;
    use pinrail_host::paths::{self, Paths};
    use pinrail_host::registration::Registration;
    use pinrail_host::server::{self, Config};
    use serde_json::json;

    const USAGE: &str = "\
Usage: pinrail-host <command> [--data-dir <dir>]

Commands:
  serve    Run the host until it is stopped, or until it has been idle for
           10 minutes while it listens for no direct connections
  start    Start a host from this binary when none of its build runs
  status   Print the running host's registration and terminal count as JSON
  stop     Stop the running host and its terminals
  service install
           Install a user service that starts the host when you log in
           (systemd on Linux, launchd on macOS), and start the host now. On
           Linux, it also turns on lingering, so that the host keeps
           running after you log out
  service remove
           Remove that service; the running host keeps running
  pair-code
           Print a link that pairs a computer with this host, without SSH,
           then ask you to confirm the code the computer shows. The host
           listens for direct connections on --address, else on the
           address it listens on already, else on this machine's
           Tailscale address, else on its local network address. It
           chooses a public address only with --address, and asks first.
           The link works once, for 5 minutes
  connect  Bridge standard input and output to the running host's socket,
           presenting its secret in the first message, for SSH. It
           first prints the line PINRAIL-LINK/1, after which the frames
           follow
  pair     Let a device connect to this host without SSH, and print a
           JSON object whose key is the host's public key, in hex. Needs
           --device and --name
  unpair   Refuse direct connections from the device --device, and print
           the paired devices left, as JSON
  key      Print the host's public key, in hex, or nothing while it has
           none
  formats  Print the snapshot formats this host reads, best first, as
           JSON; an older host hands its screens over in the first it
           can write
  hold     Keep the PTYs of the host's terminals open, as the parent of
           their programs, so that they outlive the host; the host starts
           it

Options:
  --data-dir <dir>       Pinrail's data folder (default: $PINRAIL_DATA_DIR,
                         else %LOCALAPPDATA%\\dev.pinrail.desktop on
                         Windows, else ~/.local/share/pinrail)
  --idle-exit <seconds>  With serve: exit after this long with no terminals
                         and no controller (default: 600); with hold: with
                         no terminals and no host (default: 30)
  --device <key>         With pair and unpair: the device's public key, in hex
  --name <name>          With pair: the device's name, such as MacBook
  --address <ip>         With pair-code: the address to listen on
  --port <port>          With pair-code: the port to listen on (default:
                         the port listened on, else 47620)
  --start                With connect: start a host from this binary first
                         when none of its build runs, as the app does on
                         its own computer
  --ping-every <seconds> With serve: how often a controller hears from an
                         idle host (default: 15)
  --holder-idle-exit <seconds>
                         With serve: the --idle-exit of the holders it
                         starts (default: 30)
";

    struct Args {
        command: String,
        data_dir: PathBuf,
        idle_exit: Duration,
        ping_every: Duration,
        holder_idle_exit: Duration,
        daemonize: bool,
        handshake: Option<PathBuf>,
        start: bool,
        device: Option<String>,
        name: Option<String>,
        /// What `service` does: install or remove.
        action: Option<String>,
        address: Option<String>,
        port: Option<u16>,
    }

    fn parse() -> Result<Args, String> {
        let mut args = std::env::args().skip(1);
        let mut command = None;
        let mut data_dir = None;
        let mut idle_exit = None;
        let mut ping_every = server::PING_EVERY;
        let mut holder_idle_exit = pinrail_host::holder::ALONE_EXIT;
        let mut daemonize = false;
        let mut handshake = None;
        let mut start = false;
        let mut device = None;
        let mut name = None;
        let mut action = None;
        let mut address = None;
        let mut port = None;
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--data-dir" => {
                    data_dir = Some(PathBuf::from(
                        args.next().ok_or("--data-dir needs a folder")?,
                    ))
                }
                "--idle-exit" => {
                    let seconds: u64 = args
                        .next()
                        .and_then(|s| s.parse().ok())
                        .ok_or("--idle-exit needs a number of seconds")?;
                    idle_exit = Some(Duration::from_secs(seconds));
                }
                "--ping-every" => {
                    let seconds: u64 = args
                        .next()
                        .and_then(|s| s.parse().ok())
                        .filter(|&s| s > 0)
                        .ok_or("--ping-every needs a number of seconds")?;
                    ping_every = Duration::from_secs(seconds);
                }
                "--holder-idle-exit" => {
                    let seconds: u64 = args
                        .next()
                        .and_then(|s| s.parse().ok())
                        .ok_or("--holder-idle-exit needs a number of seconds")?;
                    holder_idle_exit = Duration::from_secs(seconds);
                }
                "--daemonize" => daemonize = true,
                "--start" => start = true,
                "--device" => device = Some(args.next().ok_or("--device needs a key")?),
                "--name" => name = Some(args.next().ok_or("--name needs a name")?),
                "--address" => address = Some(args.next().ok_or("--address needs an IP address")?),
                "--port" => {
                    port = Some(
                        args.next()
                            .and_then(|p| p.parse().ok())
                            .ok_or("--port needs a port number")?,
                    )
                }
                "--handshake" => {
                    handshake = Some(PathBuf::from(
                        args.next().ok_or("--handshake needs a socket")?,
                    ))
                }
                "-h" | "--help" => return Err(String::new()),
                "-V" | "--version" => {
                    println!("{}", pinrail_host::name());
                    std::process::exit(0);
                }
                _ if command.is_none() && !arg.starts_with('-') => command = Some(arg),
                _ if command.as_deref() == Some("service")
                    && action.is_none()
                    && !arg.starts_with('-') =>
                {
                    action = Some(arg)
                }
                _ => return Err(format!("unexpected argument {arg:?}")),
            }
        }
        let command = command.ok_or("")?;
        let idle_exit = idle_exit.unwrap_or(if command == "hold" {
            pinrail_host::holder::ALONE_EXIT
        } else {
            server::IDLE_EXIT
        });
        Ok(Args {
            command,
            data_dir: data_dir.unwrap_or_else(paths::default_data_dir),
            idle_exit,
            ping_every,
            holder_idle_exit,
            daemonize,
            handshake,
            start,
            device,
            name,
            action,
            address,
            port,
        })
    }

    pub fn main() -> ExitCode {
        pinrail_host::keep_own_output_from_children();
        let args = match parse() {
            Ok(args) => args,
            Err(message) => {
                if !message.is_empty() {
                    eprintln!("pinrail-host: {message}\n");
                }
                eprint!("{USAGE}");
                return ExitCode::from(2);
            }
        };
        match args.command.as_str() {
            "serve" => {
                if let Err(error) = detach(&args) {
                    return fail(&error.to_string());
                }
                serve(args)
            }
            "formats" => {
                println!("{}", json!(server::snapshot_formats()));
                ExitCode::SUCCESS
            }
            "status" => status(&args.data_dir),
            "stop" => stop(&args.data_dir),
            "start" => match start_host(&args.data_dir) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => fail(&error),
            },
            "service" => service(&args),
            "pair-code" => pair_code(&args),
            "pair" => pair(&args),
            "unpair" => unpair(&args),
            "key" => {
                match pinrail_host::pairing::public_key(&Paths::new(&args.data_dir).host_key()) {
                    Ok(key) => {
                        if let Some(key) = key {
                            println!("{key}");
                        }
                        ExitCode::SUCCESS
                    }
                    Err(error) => fail(&error.to_string()),
                }
            }
            "connect" => connect(&args.data_dir, args.start),
            "hold" => match pinrail_host::holder::hold(&args.data_dir, args.idle_exit) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => fail(&error.to_string()),
            },
            other => {
                eprintln!("pinrail-host: unknown command {other:?}\n");
                eprint!("{USAGE}");
                ExitCode::from(2)
            }
        }
    }

    /// Takes the environment the core sends, then leaves the core's
    /// process tree, as `--handshake` and `--daemonize` ask, while the
    /// process still has one thread.
    #[cfg(windows)]
    fn detach(args: &Args) -> std::io::Result<()> {
        // the launcher starts the host detached, with its environment
        if args.daemonize || args.handshake.is_some() {
            return Err(std::io::Error::other(
                "--daemonize and --handshake are for macOS and Linux",
            ));
        }
        Ok(())
    }

    #[cfg(unix)]
    fn detach(args: &Args) -> std::io::Result<()> {
        let stream = match &args.handshake {
            Some(socket) => Some(launch::receive_env(socket)?),
            None => None,
        };
        if args.daemonize {
            launch::daemonize()?;
        }
        if let Some(stream) = stream {
            launch::report_detached(stream)?;
        }
        Ok(())
    }

    fn serve(args: Args) -> ExitCode {
        match server::serve(Config {
            data_dir: args.data_dir,
            idle_exit: args.idle_exit,
            ping_every: args.ping_every,
            holder: pinrail_host::holders::Start::Process {
                binary: std::env::current_exe().unwrap_or_else(|_| "pinrail-host".into()),
                idle_exit: args.holder_idle_exit,
            },
        }) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => fail(&error.to_string()),
        }
    }

    fn fail(message: &str) -> ExitCode {
        eprintln!("pinrail-host: {message}");
        ExitCode::FAILURE
    }

    /// Adds a device to those paired with the host of this data folder,
    /// whether or not the host runs.
    fn pair(args: &Args) -> ExitCode {
        use pinrail_host::pairing;
        let (Some(device), Some(name)) = (&args.device, &args.name) else {
            return fail("pair needs --device and --name");
        };
        let Some(device) = pairing::parse_key(device) else {
            return fail("--device needs a public key: 64 hexadecimal digits");
        };
        match pairing::pair(&Paths::new(&args.data_dir), &device, name) {
            Ok(host) => {
                println!("{}", json!({"key": pairing::key_text(&host)}));
                ExitCode::SUCCESS
            }
            Err(error) => fail(&error.to_string()),
        }
    }

    /// Installs or removes the user service that starts the host.
    fn service(args: &Args) -> ExitCode {
        use pinrail_host::service::{self, Lingering};
        match args.action.as_deref() {
            Some("install") => {
                let exe = match std::env::current_exe().and_then(|e| e.canonicalize()) {
                    Ok(exe) => exe,
                    Err(error) => return fail(&format!("this program cannot be found: {error}")),
                };
                match service::install(&exe, &args.data_dir) {
                    Ok(lingering) => {
                        println!(
                            "Installed the service that starts the Pinrail host when you log in."
                        );
                        match lingering {
                            Lingering::NotNeeded => {}
                            Lingering::TurnedOn => println!(
                                "Turned on lingering, so the host keeps running after you log out."
                            ),
                            Lingering::Refused(command) => println!(
                                "The host stops when you log out until lingering is on. To turn \
                                 it on, run:\n\n  {command}"
                            ),
                        }
                        ExitCode::SUCCESS
                    }
                    Err(error) => fail(&error.to_string()),
                }
            }
            Some("remove") => match service::remove() {
                Ok(()) => {
                    println!("Removed the service. The host that runs keeps running.");
                    ExitCode::SUCCESS
                }
                Err(error) => fail(&error.to_string()),
            },
            _ => fail("service needs install or remove"),
        }
    }

    /// Prints a pairing link, waits for a computer to use it, and pairs
    /// that computer once the person confirms its code.
    fn pair_code(args: &Args) -> ExitCode {
        use pinrail_host::client::CallError;
        let message = |error: CallError| match error {
            CallError::Rpc(e) => e["message"]
                .as_str()
                .unwrap_or("the host refused")
                .to_string(),
            other => other.to_string(),
        };
        let public = args
            .address
            .as_deref()
            .and_then(|a| a.parse::<std::net::IpAddr>().ok())
            .filter(|ip| !ip.is_loopback() && pinrail_host::interfaces::network(ip) == "other");
        if let Some(ip) = public {
            println!(
                "{ip} is a public address: anyone on the internet may reach the port there. \
                 Only paired devices are let in, but use it only if a firewall limits who can \
                 reach the port.\n"
            );
            if !confirm(&format!("Listen on {ip}? [y/N] ")) {
                return ExitCode::FAILURE;
            }
        }
        if let Err(error) = start_host(&args.data_dir) {
            return fail(&error);
        }
        let Some((_, mut client)) = running(&args.data_dir, true) else {
            return fail("no host is running");
        };
        let made = match client.call(
            "host.pair_code",
            json!({"address": args.address, "port": args.port}),
        ) {
            Ok(made) => made,
            Err(error) => return fail(&message(error)),
        };
        println!(
            "In Pinrail on your computer, open Settings › Hosts, choose Add a host › Pair \
             with a code, and paste this link:\n\n  {}\n\nThe link works once, for 5 \
             minutes. Pinrail connects to this machine at {}.\n",
            made["link"].as_str().unwrap_or_default(),
            made["address"].as_str().unwrap_or_default(),
        );
        let request = loop {
            match client.call("host.pair_wait", json!({"pairing": made["pairing"]})) {
                Ok(found) if found["device"].is_string() => break found,
                Ok(_) => continue,
                Err(CallError::Rpc(e)) if e["data"]["code"] == "expired" => {
                    return fail("the link expired; run pair-code again for a new one");
                }
                Err(error) => return fail(&message(error)),
            }
        };
        let name = request["name"].as_str().unwrap_or_default();
        println!(
            "{name} asks to pair with this machine. Check that Pinrail on it shows the \
             code {}.\n",
            request["code"].as_str().unwrap_or_default()
        );
        let yes = confirm(&format!("Pair {name}? [y/N] "));
        match client.call(
            "host.pair_answer",
            json!({"pairing": made["pairing"], "device": request["device"], "paired": yes}),
        ) {
            Ok(answer) if answer["paired"] == true => {
                println!("Paired {name}.");
                ExitCode::SUCCESS
            }
            Ok(_) => {
                println!("Did not pair {name}.");
                ExitCode::FAILURE
            }
            Err(error) => fail(&format!(
                "{}; run pair-code again for a new link",
                message(error)
            )),
        }
    }

    /// Asks `question` and reads a yes, `y` or `yes`, from standard input.
    fn confirm(question: &str) -> bool {
        use std::io::Write;
        print!("{question}");
        let _ = std::io::stdout().flush();
        let mut line = String::new();
        if std::io::stdin().read_line(&mut line).is_err() {
            return false;
        }
        matches!(line.trim().to_lowercase().as_str(), "y" | "yes")
    }

    /// Removes a device from those paired with the host of this data
    /// folder.
    fn unpair(args: &Args) -> ExitCode {
        use pinrail_host::pairing;
        let Some(device) = args.device.as_deref().and_then(pairing::parse_key) else {
            return fail("unpair needs --device with a public key: 64 hexadecimal digits");
        };
        match pairing::unpair(&Paths::new(&args.data_dir), &device) {
            Ok(left) => {
                println!("{}", pairing::to_json(&left));
                ExitCode::SUCCESS
            }
            Err(error) => fail(&error.to_string()),
        }
    }

    /// The running host's registration and a connection to it, as an
    /// observer or its controller, or `None` when no host of this boot
    /// answers.
    fn running(data_dir: &std::path::Path, observe: bool) -> Option<(Registration, Client)> {
        let registration = Registration::read(&Paths::new(data_dir).registration())?;
        if !registration.may_be_live() {
            return None;
        }
        let client = if observe {
            Client::observe(&registration)
        } else {
            Client::connect(&registration)
        }
        .ok()?;
        Some((registration, client))
    }

    fn status(data_dir: &std::path::Path) -> ExitCode {
        let Some((registration, mut client)) = running(data_dir, true) else {
            println!("{}", json!({"running": false}));
            return ExitCode::from(1);
        };
        let info = match client.call("host.info", json!({})) {
            Ok(info) => info,
            Err(error) => return fail(&error.to_string()),
        };
        let mut out = registration.to_json();
        let map = out.as_object_mut().expect("an object");
        map.remove("secret");
        map.insert("running".to_string(), json!(true));
        map.insert("terminals".to_string(), info["terminals"].clone());
        println!("{out}");
        ExitCode::SUCCESS
    }

    /// Bridges standard input and output to the running host's socket, for
    /// a core that reaches this computer over SSH. The first message, its
    /// `hello`, gets the host's secret, so being able to run this command
    /// as the person is what lets a remote core in.
    fn connect(data_dir: &std::path::Path, start: bool) -> ExitCode {
        if start && let Err(error) = start_host(data_dir) {
            return fail(&error);
        }
        let Some(registration) = Registration::read(&Paths::new(data_dir).registration())
            .filter(Registration::may_be_live)
        else {
            return fail("no host is running");
        };
        let socket = match pinrail_host::net::connect(&registration.socket) {
            Ok(socket) => socket,
            Err(error) => return fail(&error.to_string()),
        };
        // what a login shell printed before this program ran comes before
        // this line, which the core reads up to
        {
            use std::io::Write;
            let mut stdout = std::io::stdout().lock();
            if stdout
                .write_all(pinrail_host::link::LINK_MARKER)
                .and_then(|()| stdout.flush())
                .is_err()
            {
                return fail("the output closed");
            }
        }
        let mut stdin = std::io::stdin().lock();
        let first = match frame::read_blocking(&mut stdin) {
            Ok(Some(first)) => first,
            _ => return fail("the first message must be a hello"),
        };
        let Ok(mut hello) = serde_json::from_slice::<serde_json::Value>(&first.payload) else {
            return fail("the first message must be a hello");
        };
        hello["params"]["secret"] = json!(registration.secret);
        let mut writer = match socket.try_clone() {
            Ok(writer) => writer,
            Err(error) => return fail(&error.to_string()),
        };
        if frame::write_blocking(&mut writer, &Frame::json(&hello)).is_err() {
            return fail("the host closed the connection");
        }
        let mut reader = socket;
        // flushed after each read: stdout is line-buffered, and frames are
        // binary
        let output = std::thread::spawn(move || {
            use std::io::{Read, Write};
            let mut stdout = std::io::stdout().lock();
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if stdout
                            .write_all(&buf[..n])
                            .and_then(|()| stdout.flush())
                            .is_err()
                        {
                            break;
                        }
                    }
                }
            }
        });
        let _ = std::io::copy(&mut stdin, &mut writer);
        // the end of the input, for the host to read: a socket closes its
        // writing; a pipe cannot close one way, so on Windows the bridge
        // lets go of all of it, as the side that wrote is gone
        let how = if cfg!(windows) {
            std::net::Shutdown::Both
        } else {
            std::net::Shutdown::Write
        };
        let _ = writer.shutdown(how);
        let _ = output.join();
        ExitCode::SUCCESS
    }

    /// Starts a host from this binary when none of its build runs, as the
    /// app does on its own computer: a host of another build hands its
    /// terminals over. The host's agents start from this process's
    /// environment, the login shell's, without what the SSH session set.
    fn start_host(data_dir: &std::path::Path) -> Result<(), String> {
        let bundled = std::env::current_exe()
            .and_then(|exe| exe.canonicalize())
            .map_err(|e| format!("this program cannot be found: {e}"))?;
        let launcher = launch::Launcher {
            bundled,
            data_dir: data_dir.to_path_buf(),
            env: std::env::vars()
                .filter(|(key, _)| !key.starts_with("SSH_"))
                .collect(),
            // tests start the host detached, apart from the system's
            // service manager
            methods: if std::env::var("PINRAIL_HOST_START").as_deref() == Ok("detached") {
                vec![launch::Method::Detached]
            } else {
                launch::Launcher::methods()
            },
        };
        launcher
            .ensure(&|line| eprintln!("pinrail-host: {line}"))
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    fn stop(data_dir: &std::path::Path) -> ExitCode {
        let Some((_, mut client)) = running(data_dir, false) else {
            eprintln!("pinrail-host: no host is running");
            return ExitCode::SUCCESS;
        };
        if let Err(error) = client.call("host.stop", json!({"stop_terminals": true})) {
            return fail(&error.to_string());
        }
        client.wait_closed();
        // the host removes its registration as it exits
        let registration = Paths::new(data_dir).registration();
        for _ in 0..150 {
            if !registration.exists() {
                return ExitCode::SUCCESS;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        fail("the host did not exit within 15 seconds")
    }
}

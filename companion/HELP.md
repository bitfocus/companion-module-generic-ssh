## Generic SSH

An SSH client for Companion.

### Overview

This module can harness the power of SSH to allow you to do anything from configure servers, network equipment, and much more, right from Companion!

### Configuration

- **Target Hostname/IP** (required): Hostname or IP address of the server to connect to.
- **Target Port** (required): TCP port of the SSH server. Default is 22.
- **Username** (required): Username to log in with.
- **Authentication**: How to log in:
  - Password: log in with the **Password**.
  - Private Key: log in with a key pasted into the **Private Key** field. Paste the whole contents of the key file, including the `BEGIN` and `END` lines.
  - Private Key file: log in with the key in the **Private Key file**, given as the full path to the file on the machine running Companion.
- **Private Key passphrase**: Passphrase to decrypt the private key, if it is encrypted.
- **Keepalive Interval (ms)**: How often to send keepalive messages, to stop the connection being closed when idle, and to notice when the connection has dropped. Default is 10000 for new connections. Set to 0 to disable.
- **Connection timeout (ms)**: How long to wait for the connection and login to complete before giving up. Increase this if the server is slow to ask for a password.
- **Prefered Cipher Methods**: Prefer a type of cipher when negotiating with the server. Auto uses the default order, which works for most servers.

The password, private key and passphrase are stored as secrets by Companion, and are never written to the log.

Older encrypted RSA keys (which have `Proc-Type` and `DEK-Info` lines after the `BEGIN` line) can't be pasted into the Private Key field. Use the Private Key file option for these instead.

If the connection is lost, the module reconnects automatically, waiting a little longer after each failed attempt (up to 1 minute). If the login is rejected, it waits 5 minutes before trying again (up to 30 minutes), so that repeated failed logins don't get Companion blocked by the server. If the config can't be used, such as a private key file which can't be read, it tries again every 30 seconds. Saving the connection config tries again straight away.

### Actions

- **Execute SSH Command**
  - Runs a command. Multiple lines are run in order as a single script, so variables set on one line are available on the next.
  - Wait for the command to finish: when enabled (the default), the action waits for the command to finish and provides its output as the result of the action. Choose where to store the result (such as a local or custom variable) in the action. Disable this for commands which take a long time, when nothing needs to wait for them, as Companion may stop actions which run for a long time.
  - Result (when waiting):
    - Output: the text the command printed to STDOUT, without the final line break. The action fails if the command exits with a non 0 code.
    - Full result: an object with `stdout`, `stderr` and `exitCode`, for example use `$(local:result).exitCode` in an expression. The action only fails if the command could not be run, so commands like `systemctl is-active` which use the exit code to report a state can still be used.
  - Run as login shell: loads the user's profile before running the command, like an interactive session does. Enable this if commands or `PATH` changes from your profile are not found. This requires a unix style shell on the server.
  - Output is limited to 64KB.
- **Execute SSH Command in Shell Session (Advanced)**
  - Runs the commands in an interactive shell session, like typing them into a terminal. Each line is run in order, after the previous one has finished.
  - Use this for commands which need a terminal, or to answer a prompt from a command (see Limitations below).
  - When the commands are done, `exit` is sent to close the session. For some commands this may not work, and the session may stay open. You can try putting `;exit` at the end of the command (or something similar, depending on your shell) to close the session.
  - A shell session which exits with a non 0 code is reported as a failure. STDERR can't be told apart from other output in a shell session, so it doesn't count as an error for this action.
- **Execute SSH Command (Legacy)**
  - This action is kept so that existing buttons keep working. For new buttons, use "Execute SSH Command" instead.
  - Each line is run as a separate command, and all of the commands are started at the same time, without waiting for each other.
  - A command which exits with a non 0 code, or writes anything to STDERR, is reported as a failure.

When "Execute SSH Command" waits for the command to finish and the running actions are aborted, the command is stopped.

Otherwise, the actions finish as soon as the commands have been started, without waiting for them. If a command fails after that, the error is shown in the Companion log, and the Command Error feedback and variable are set.

The output from the server is written to the debug log.

### Feedbacks

- **Command Error**: Active when the last command(s) run by any action of this connection failed, for example exited with a non 0 code or wrote to STDERR.

### Variables

- **Command Error** (`returnedError`): `true` when the last command(s) run by any action of this connection failed, otherwise `false`.

### Limitations

- Commands that require interactive keyboard input or prompts are not officially supported.
  - You can use the "Execute SSH Command in Shell Session (Advanced)" action and answer a prompt from the previous command, for example by putting `Y` on the line after `apt-get install examplepackage`. However, if the command does not prompt as expected, or prompts more than expected, the shell session may stay open indefinitely. Where possible, use an option to accept prompts by default instead, for example `apt-get install examplepackage -y`.
  - For the same reason, using `sudo` may cause problems if it prompts for a password. It is recommended to log in as a user that has permission to run the commands without any prompts.

### Troubleshooting

- **Timed out while waiting for handshake**: the connection and login didn't complete within the Connection timeout. Some servers are slow to ask for a password, often because they look up the hostname of the client (`UseDNS` in the OpenSSH server config). Increase the Connection timeout, for example to 60000.
- **The server can be reached from a terminal, but not from Companion on macOS**: macOS may be blocking Companion from accessing the local network. Check that Companion is allowed under System Settings → Privacy & Security → Local Network.
- **Debug logs**: the connection logs details of the connection and login at the debug level, which can help to find the cause of a problem.

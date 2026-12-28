# Remote access

Drive T3 Code from your phone, browser (`app.t3.codes`), or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

## T3 Connect (recommended)

T3 Connect links your host to your other devices without router port-forwarding. When a device can reach the host over your LAN or Tailscale, the desktop and mobile apps connect directly instead, which is faster and allows attachments up to 2 GB. This needs no setup. On Windows, allow T3 Code when Windows Firewall asks.

- **Desktop host**: Open **Settings → Sharing & access**, sign in, and turn on **T3 Connect**. Closing the desktop app's last window stops its local server unless you turn on **Settings → Labs → Keep running in tray** on Windows or Linux; then T3 Code keeps running in the system tray until you choose **Quit** from the tray icon. Use the [background service](./background-service.md) for unattended access.
- **CLI / headless host**: Run `t3 up` (or `t3 connect` / `t3 up --connect --lan --yes` for non-interactive scripts) and complete the printed sign-in link on any device. Check status with `t3 status [--json]`.
- **Other devices**: Sign in to the same T3 Connect account. Every environment on the account is added and connects by itself. To leave one out on a device, switch it off or remove it in **Settings → Environments**. A removed environment stays removed on that device until you add it again or sign out.

On Linux, **Keep running in tray** needs a desktop with a system tray. Without one, closing the window quits T3 Code.

While T3 Code is hidden in the tray, it can still notify you when a thread finishes or needs you. If notifications are off, choose **Turn on notifications** next to the setting.

### Add a machine without signing in on it

On the machine you want to add, run this command with a verified email address on your T3 account. Check the address carefully. Whoever owns it can approve the request and control this machine.

```sh
t3 connect --for you@example.com
```

Save the code the command prints. You can close the terminal. In the T3 Code desktop app, click the T3 Connect notification to review the request. The machine supplies its own name. Only select **Add machine** if the code matches the one you saved. The background service connects it automatically.

Closing the notification, selecting **Not now**, or rejecting a request mutes join notifications for this account on this desktop for 24 hours. Requests made during that time stay silent. To turn off these notifications, go to **Settings → General → Notifications → T3 Connect join requests**.

To review pending requests on any signed-in device, open your account menu → **T3 Connect**. Requests last up to 7 days and can expire earlier if the list fills up. If your request disappears before you approve it, run the command again and compare the new code.

Run `t3 connect request status` to check progress or `t3 connect request cancel` to withdraw the request. If setup fails after the machine uses your approval, run the command again and approve the new code.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Environments**, run `t3 environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

By default, any device signed into your T3 Connect account can connect. Turn on **Require approval for new devices** in **Settings → Sharing & access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `t3 auth connect-device approve <code>`. Revoke devices anytime in **Settings → Sharing & access** or `t3 auth connect-device revoke <code>`.

### More machines with T3 Chat

Free T3 Connect accounts can link up to **3 host machines** (phones and browsers don't count). Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat** to raise the limit to **10** (Pro) or **100** (Premier).

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `t3 up --lan` (background service) or `t3 serve --lan` (foreground), then run `t3 pair` to generate a QR code / pairing URL (`t3code://pair` opens directly in the desktop app).
- **Hosted web app (`app.t3.codes`)**: Requires an HTTPS endpoint (T3 Connect or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser or pair from the desktop/mobile app. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, T3 Connect). T3 Code learns LAN and Tailscale routes from any host that has T3 Connect or network access on. It reconnects over the route that worked last, then moves to a higher-priority route once that one is connected, so switching never interrupts your session. Reorder or add routes in **Settings → Environments** (**Add route**).

Routes T3 Code finds for a machine you added through T3 Connect still sign in through T3 Connect, so they stop working within an hour if T3 Connect is unreachable. To make one independent, choose **Pair directly** on that route while you are connected through T3 Connect. The button appears only when the machine runs a T3 Code version that supports it; update the machine if you don't see it. The host then lists this device under **Sharing & access** like any paired device, and you can revoke it there. Signing out of T3 Connect, or switching accounts, removes these routes from the device.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
- **CLI**: Run `t3 serve --tailscale-serve` or `t3 pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Machines that are often offline

T3 Code learns which machines stay online. A machine that is online less than 22 hours on most days, such as a laptop, counts as often offline after two days of use. While another machine is connected or connecting, mobile loads without waiting for it and does not report it as failing to connect. Load balancing picks it only when no other machine can take the thread, also while it is online. There is no setting.

## Declarative desktop connections

Managed desktop installations can provision a stable fleet without an interactive pairing step.
Give each server a stable `T3CODE_ENVIRONMENT_ID` and set `T3CODE_MANAGED_ACCESS_TOKEN_FILE` to the
path of a file holding the shared token. The server reads the file at startup and refuses to start
if it is missing, unreadable, or empty. `T3CODE_MANAGED_ACCESS_TOKEN` still accepts the token
inline, but set only one of the two. Then start the desktop app with
`T3CODE_MANAGED_CONNECTIONS_FILE` pointing to a JSON file:

```json
{
  "version": 1,
  "connections": [
    {
      "environmentId": "fleet:build-host",
      "label": "build-host",
      "httpBaseUrl": "https://build-host.example.ts.net/",
      "wsBaseUrl": "wss://build-host.example.ts.net/",
      "token": { "$file": "/run/secrets/t3code-fleet-token" }
    }
  ]
}
```

`token` is either `{ "$file": "/absolute/path" }` or the token itself. With `$file` the connections
file holds no secret and can be generated and shared freely; the desktop reads the token file on
every load, so a rotated token takes effect without editing the connections file. If any token
file is missing, unreadable, empty, or uses a relative path, the desktop logs a warning and
skips that connection while loading the others. It removes that connection’s stale credentials
and retries the file on the next load. An inline token makes the connections file a secret:
keep it mode `0600`.

Each connection is on unless it sets `"enabled": false`. The file owns that state: the settings
switch is locked for managed connections, and every load re-applies the declared value.

The desktop catalog overlays these entries on its encrypted user-managed catalog and reconciles
removed entries on the next load. Treat the token files and server token as secrets. Use this mode
only over a trusted private network or authenticated HTTPS endpoint, and rotate the token on every
server and client together.

## Encrypted fleet enrollment

An encrypted fleet enrollment adds several machines to a phone at once. For each machine it holds
the machine's address and a reusable enrollment credential that only that machine accepts. The
phone pairs with each machine directly, and each machine issues the phone its own session. No
shared server token is included, so the ciphertext can be kept in a public Git repository.

Create a dedicated age identity for your phones and back it up in a password manager. Put its
public `age1…` recipient in an age recipients file alongside your existing SSH public keys. Keep
the `AGE-SECRET-KEY-…` identity private.

### Create a bundle

On each machine, with the same state directory and configuration as its running server, export
that machine's entry:

```sh
t3 auth enrollment export \
  --recipients-file recipients.txt \
  --output build-host.age \
  --label phones
```

The command finds the machine's own address in the fleet manifest named by
`T3CODE_FLEET_MANIFEST_FILE` or `--fleet-manifest`, matched by its `T3CODE_ENVIRONMENT_ID`:

```json
{
  "version": 1,
  "environments": [
    {
      "environmentId": "fleet:build-host",
      "label": "build-host",
      "httpBaseUrl": "https://build-host.example.ts.net/",
      "wsBaseUrl": "wss://build-host.example.ts.net/"
    }
  ]
}
```

Both URLs must be the server origin, without a base path. The command uses the standard `age`
executable, checks the recipients before creating the credential, and replaces the output only
after encryption succeeds. A failure before publication revokes its new credential and keeps any
previous output. The default lifetime is 365 days; use `--ttl` to choose a positive, finite
lifetime.

Each export decrypts to a document with one entry:

```json
{
  "version": 2,
  "type": "t3code.fleet-enrollment",
  "environments": [
    {
      "environmentId": "fleet:build-host",
      "label": "build-host",
      "httpBaseUrl": "https://build-host.example.ts.net/",
      "wsBaseUrl": "wss://build-host.example.ts.net/",
      "credential": "t3enroll1.…",
      "expiresAt": "2027-10-17T00:00:00.000Z"
    }
  ]
}
```

A bundle is the same document with every machine's entry in `environments`: at most 100 machines,
each listed once, and at most 64 KiB decrypted. To build one, export to a temporary age identity
of your own, then decrypt the exports, combine their entries, and encrypt the result to your
recipients without writing the plaintext to disk:

```sh
for file in exports/*.age; do age -d -i export-identity.txt "$file"; done |
  jq -cs '{version: 2, type: "t3code.fleet-enrollment", environments: map(.environments[])}' |
  age -e -a -R recipients.txt -o fleet.age
```

### Join on mobile

Choose **Import fleet file** when adding an environment, select `fleet.age`, and import the
backed-up age identity when prompted. Review the machines and the expiry, then choose **Join**.
The phone pairs with every machine at once and shows each one's result. A machine that is offline
or rejects its credential does not stop the others; choose **Retry** to try the failed machines
again. Joined machines are ordinary connections that you can edit or remove. A machine keeps a
device's session for as long as the credential that enrolled it is valid. A machine left out of
a newer bundle stays on the phone until you remove it.

Machines already on the phone are skipped, so importing the same bundle later joins machines that
were offline before. A machine whose session was rejected, for example after it was revoked, is joined
again.

age protects the file's contents but does not verify who published it, so only join machines you
expected. The phone keeps the identity in secure storage; Settings lets you import or remove it
and copy its public recipient. Decrypted enrollment data is kept in memory.

To skip choosing the file, publish `fleet.age` at an `https://` address and share it as a link.
Opening `t3code://connections/new?fleetEnrollment=<file URL>`, with the file URL
percent-encoded, downloads the file into **Add environment** (builds with their own app scheme
use that scheme). The **Add environment** scanner also accepts any web page URL carrying the same
`?fleetEnrollment=<file URL>` parameter, so one QR code can serve both the phone's camera, through
a page that opens the app, and the in-app scanner. The phone opens the file with its stored age
identity, or asks for it if none is stored. You still review the machines before joining.

### Revoke and rotate

Each machine's credential can enroll several devices until it expires or is revoked. On that
machine, list and revoke it with `t3 auth pairing list` and `t3 auth pairing revoke <id>`; the
export prints the id. Creating a new export does not revoke an older one. To rotate enrollment,
distribute a replacement bundle, then revoke the old credential on each machine. Existing device
sessions remain valid until the old credential's expiry or separate revocation under authorized
clients.

After reinstalling the app, import the same backed-up age identity to open the existing file. A
newly generated identity cannot decrypt it until you add that identity's recipient and re-encrypt
the file. Removing a recipient only protects future ciphertext: previously published copies remain
readable by that key. If a phone is lost, revoke each machine's enrollment credential and that
phone's sessions on each machine.

Revoke active enrollment credentials before rolling a server back to a version that does not
support them; older versions cannot list their pairing records.

## Desktop-managed SSH

In the desktop app, open **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). T3 Code downloads its runtime to `~/.t3/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `t3 auth session revoke <id>`.
- If you open the T3 Code app on the host itself while a server started over SSH uses the host's default T3 home, the app stops that server and uses the home, and the SSH environment reconnects to the app's server. This interrupts work running on that server. A server from a newer T3 Code version is left running, and the app explains how to stop it.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: T3 Code lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo t3 browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the T3 server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two T3 Code machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `t3 environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both machines first: older versions refuse links unless **Settings → Labs → Linked environments** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.
- **Plain HTTP on a LAN**: A link can use a machine's plain `http://` IP address in a private range (`10.x`, `172.16–31.x`, `192.168.x`) when it is the only kind of address offered. If you also offer an HTTPS, Tailscale, or T3 Connect address, as picking a machine from the list does when it has one, the link uses only that and never falls back to plain HTTP. Forget an existing encrypted link before switching to plain HTTP. Plain HTTP to any other address or hostname is refused, except loopback and Tailscale addresses. If the server sends its requests through a proxy, add the exact LAN address to `NO_PROXY` (ranges like `192.168.0.0/16` don't work). Otherwise the link's credentials pass through the proxy unencrypted.

### Keep links from a file

A server can keep its links from a JSON file instead of linking by hand, which
suits a fleet set up by configuration management. Point
`T3CODE_MANAGED_PEER_LINKS_FILE` at a file like this:

```json
{
  "version": 1,
  "links": [
    {
      "environmentId": "fleet:build-host",
      "label": "build-host",
      "urls": ["https://build-host.example.ts.net/"],
      "access": "full-access",
      "pairingCode": { "$file": "/run/secrets/build-host-enrollment" }
    }
  ]
}
```

`pairingCode` must work more than once, so use that machine's
[enrollment credential](#encrypted-fleet-enrollment) (`t3 auth enrollment
export`), given inline or as `{ "$file": "/absolute/path" }`. It needs the
scopes of the access you pick; a default enrollment has them. Linked
environments must be on for both machines.

The server applies the file at startup and every few minutes after. It links a
listed machine once it answers, links again when its entry or credential
changes or the link nears expiry, and removes a link whose entry you delete,
or every one when the variable is unset. Links made by hand are left alone. A
trust cluster both machines are in takes over the file's link, and the file
makes one again only if the cluster's lapses or ends. If the file cannot be read, nothing changes and the server log says why. Revoking
the enrollment credential on the other machine stops new links; also revoke
the existing link there in **Settings → Sharing & access**.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

A **No project** thread continues in its own new folder under **No project** on the other machine. Update T3 Code on both machines first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other machine treats two names as the same file, the move also stops. In both cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Review comments, terminal excerpts and page annotations come along when T3 Code is up to date on both machines. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the thread's folder must be a Git repository with at least one commit.

Update T3 Code on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Trust clusters

A trust cluster lets machines and devices find each other after one invitation per member. Each server links the other servers its membership allows it to reach. A phone or browser that joins gets the available servers as saved environments. Members exchange signed membership records and connect directly over the addresses the servers announce.

Nothing enters a cluster by being added somewhere else. Each member joins by redeeming an invitation itself.

```sh
t3 cluster create personal            # on the first machine
t3 cluster invite personal            # prints an invitation, good for one machine for an hour
t3 cluster join -                     # on the second machine, paste just the token, then send EOF
t3 cluster invite personal --client   # for a phone or browser: Settings → Environments → Clusters → Join a cluster
```

Keep the inviting server running until the invitation is redeemed. Treat the invitation like a password. Use stdin or `@<file>` to keep it out of shell history. Servers check for local changes every 30 seconds and ask peers for updates every five minutes. Use **Sync now** or `t3 cluster sync` to request an update sooner.

In **Settings → Environments**, choose which member to manage.

- **Clusters · This device** is the app itself, as a client. Join here with an invitation made for a device to get every machine in the cluster as a saved environment.
- **Clusters · [environment]** is that machine, managed through your connection to it: create a cluster, invite a machine, a device or another cluster, join with an invitation, remove members, share, and set what it offers. An invitation for a device also shows as a QR code. On mobile this is on the environment's own page. Changing anything needs access to manage that environment; a membership that comes from its clusters file is changed in the file.

- **What a member is.** A server hosts an environment; a client is a device running the app. A server can be let in to others (`reach`), let others in (`serve`), or both. A client only reaches. `t3 cluster join --provide-only` joins a machine that others can use but that gets access to none of them; `--reach-only` is the reverse. `t3 cluster invite --admit` lets the new member invite and remove members too.
- **How much access.** A server's agents get full access on the others unless the invitation says less (`--access`) or the machine being reached offers less (`t3 cluster set <cluster> --offer approval-required`). The narrowest limit applies, including any managed policy. These limits apply to machine links only. Device invitations grant standard client access, including terminal access. Invite only devices you trust with that level of control.
- **Several clusters.** A machine or device can be in any number. Clusters do not learn of each other through a shared member.
- **Share one cluster with another.** To let your cluster use someone else's machines without them reaching yours, run `t3 cluster invite <yours> --for-cluster` and have them run `t3 cluster share <theirs> -`. Every server in their cluster joins yours providing only, including ones added later. Each new membership starts with the serving machine’s current link limit and configured addresses. You can then change them for each cluster separately. Sharing stops after one hop. Use `t3 cluster unshare` to stop sharing and revoke the reusable invitation on the issuer to prevent future redemptions. Every member of the sharing cluster can read that invitation.
- **Removing a member.** `t3 cluster remove <cluster> <member>` ends its access on every member as each hears of it; a machine that is off hears when it next starts. Add `--distrust` for a machine that was lost or broken into: everyone it admitted goes with it. A member can remove only members admitted no closer to the cluster's creator than itself. `t3 cluster leave` removes the machine you run it on and keeps the members it admitted.
- **What it creates.** Ordinary links and paired sessions. They appear in **Settings → Environments** and **Settings → Sharing & access** like any other, and revoking one there works until the cluster finds the link failing and makes it again. To end a member's access for good, remove it from the cluster. A link you made by hand is never replaced or removed by a cluster.
- **Addresses.** Each server announces the addresses it is reachable at, preferring its Tailscale HTTPS name. On a direct Tailscale IPv4 listener, discovery uses the matching MagicDNS name and port. A bare shared IPv4 address alone cannot identify a tailnet. Pass `--url` to `create`, `join` or `set` to announce a specific HTTPS or Tailscale address.

**Moving from existing pairings.** Keep existing connections while you enroll two servers. Try a device invitation in a fresh app profile and check both discovery and removal there. Existing saved environments and manual or managed links can mask which grant you are testing. Retire old grants one at a time, remove any managed entry at its source, and sync again. Removing a cluster member leaves independent pairings intact.

To keep a machine's memberships in a file, list them in `userdata/clusters.json` (or the file `T3CODE_CLUSTERS_FILE` names). The server joins what the file names and leaves what it stops naming:

```json
{
  "clusters": [
    { "inviteFile": "/run/secrets/t3-cluster-personal", "offer": "full-access" },
    {
      "inviteFile": "/run/secrets/t3-cluster-family",
      "provideOnly": true,
      "offer": "approval-required"
    }
  ]
}
```

Use a reusable invitation for this (`t3 cluster invite <cluster> --reusable --ttl 365d`) and keep it secret: anyone who reads it can join until it expires or you end it with `t3 cluster revoke-invite`. A machine removed from a cluster does not rejoin from its file.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `t3 auth --help`.

The page covers every environment at once. It lists each client once, with when it last connected to each environment, followed by the pairing links still open. Pick one environment at the top on web and desktop, or in the filter on mobile, to see only that one; on web and desktop this also shows what belongs to that computer, such as network access and its MCP address.

The switches below, such as **Require approval** and the managed tunnel, change every environment shown that allows it. A switch is off and says "Mixed" while environments differ; turning it on turns it on everywhere. Most phones can turn a tunnel off but not on again, so the app asks first.

Open a device to revoke it on every environment shown that lists it and that you can manage. **Sign out all other clients** signs out every client except this one, ends unused pairing links, and breaks the links other machines have to these environments. The app names any environment where a client may still have access, so you can try again there. Clients that only look alike stay separate sessions, because T3 Code can't tell whether they are the same device. If a device you revoke is also listed as a separate client, revoke that one too.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `t3 pair`, `t3 auth pairing create`, or `t3 auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). Re-pair with a fresh link to change an existing client's scopes.
- **Deregister from T3 Connect**: Open your account menu → **T3 Connect → Deregister** (or `t3 connect unlink` / `t3 connect logout` on CLI hosts). Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same T3 home, **Open in** still works locally).

If a server started with `t3 serve` already uses this computer's T3 home, the desktop app does not start a second one. Pair with it under **Available on this computer** in **Settings → Environments** (one-click pairing needs the same T3 Code version as the desktop app; otherwise run `t3 pair` and paste the link). To pick the mode for a single launch, start the desktop app with `--backend-mode=client-only` or `--backend-mode=managed`.

## Group occasional machines

Use [environment groups](./environment-groups.md) to declare which machines appear by default and show or hide a group for the current client session. Hidden environments stay connected.

## Troubleshooting

See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.

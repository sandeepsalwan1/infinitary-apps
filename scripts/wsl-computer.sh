#!/bin/bash
# wsl-computer.sh - the inside of the disposable WSL 2 Ubuntu 24.04 computer
# wsl.yml makes on GitHub's hosted Windows machine (docs/linux-packages.md,
# "A WSL computer"). wsl.yml runs each phase through wsl.exe, as root or as
# the computer's one standard user, `worker`, in the order below.
#
# usage: wsl-computer.sh <phase>
#
#   first        root, before systemd: the standard user, and /etc/wsl.conf
#                turning systemd on with that user as the default
#   boot         root, after WSL starts the distribution again: waits for
#                systemd, keeps the user's services running after logout,
#                points apt at the runner's cloud's mirror, and with
#                INF_WSL_NAMESPACES=blocked stops every user namespace
#   install      root: the Ubuntu package from INF_WSL_PACKAGES, checked
#                against that folder's SHA256SUMS, installed with apt
#   join         worker: the package's own program joins the home in
#                INF_WSL_LINK, answering its question with yes
#   home         root, for a check: Node, pnpm and the run's own source from
#                the checkout in INF_WSL_SOURCE, with its packages installed,
#                in /opt/infinitary-home, apart from anything the worker runs
#   check        root: the check INF_WSL_CHECK names under tests/wsl, which
#                plays the home on this computer, for at most INF_WSL_MINUTES
#   sample       worker: one look at the work, kept in the evidence; exits 3
#                once the home removed this computer
#   record-user  worker, then record-root as root: everything the evidence
#                keeps about this computer at the end
#   seal         root: the evidence as one archive, sealed for the RSA public
#                key in INF_WSL_KEY (base64 of its PEM file), in INF_WSL_SEALED
#   keep         root: the evidence as it is, into INF_WSL_KEPT, for a check
#                whose home stood on this computer and so names nothing else
#
# The evidence gathers in INF_WSL_EVIDENCE, /var/tmp/infinitary-wsl unless set.
#
# Joined by a link, the evidence names the home - its name and addresses in
# the journal and the join's words - so it stays inside the distribution
# until `seal`, and this script prints only facts that name nothing of the
# home: the public run log of a public project shows them.
# scripts/wsl-evidence.sh opens a sealed archive on the computer that holds
# the private key. A check's stand-in home is this computer's own loopback.
set -uo pipefail

PHASE="${1:-}"
WORKER=worker
# Where the evidence waits for `seal`: inside the distribution, never on the
# Windows side.
EVIDENCE="${INF_WSL_EVIDENCE:-/var/tmp/infinitary-wsl}"
# The package's program, as the home's command for another computer starts it
# (UBUNTU_PACKAGE_BIN, src/core/devices/ubuntuPackage.ts).
PROGRAM=/opt/infinitary/infinitary
# A check's stand-in home: its own Node, pnpm and source, which the worker's
# PATH never reaches, so the package meets only what apt installed.
STAND_IN=/opt/infinitary-home

say() { printf '%s\n' "$*"; }
fail() {
  printf '::error title=WSL computer::%s\n' "$*"
  exit 1
}

# The user's own systemd and bus, which a wsl.exe session does not set.
user_session() {
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
}

# installed.json in the work's data folder: the background service and the
# copy of the app the work runs, when it keeps one (src/core/helper/background.ts).
installed_file() {
  find "$HOME/.config" -maxdepth 5 -path '*/work/installed.json' 2>/dev/null | head -n 1
}

installed_field() {
  python3 -c '
import json, sys
data = json.load(open(sys.argv[1]))
value = data
for key in sys.argv[2].split("."):
    value = value.get(key) if isinstance(value, dict) else None
print("" if value is None else value)
' "$1" "$2" 2> /dev/null
}

namespace_probe() {
  # The AppImage launcher's own probe (SANDBOX_PROBE, docs/devices.md).
  if unshare -Ur true 2> /dev/null; then echo passes; else echo fails; fi
}

case "$PHASE" in
  first)
    set -e
    id "$WORKER" > /dev/null 2>&1 || useradd --create-home --shell /bin/bash "$WORKER"
    printf '[boot]\nsystemd=true\n\n[user]\ndefault=%s\n' "$WORKER" > /etc/wsl.conf
    . /etc/os-release
    say "release: $PRETTY_NAME"
    say "kernel: $(uname -r)"
    ;;

  boot)
    set -e
    [[ "$(ps -p 1 -o comm=)" == systemd ]] || fail "systemd is not process 1 after the restart."
    state="$(timeout 180 systemctl is-system-running --wait 2> /dev/null || true)"
    say "systemd: $state"
    [[ "$state" == running || "$state" == degraded ]] || fail "systemd did not finish starting: $state"
    loginctl enable-linger "$WORKER"
    uid="$(id -u "$WORKER")"
    for _ in $(seq 60); do
      systemctl is-active --quiet "user@$uid.service" && break
      sleep 1
    done
    say "the user's systemd: $(systemctl is-active "user@$uid.service")"
    install -d -o "$WORKER" -m 700 "$EVIDENCE"
    # Ubuntu's main archive can slow to a crawl from a hosted runner, while
    # the mirror in the runner's own cloud is fast; apt tries it first and
    # the image's own archive after it (scripts/check-linux-package.sh).
    sources=/etc/apt/sources.list.d/ubuntu.sources
    if [[ -f "$sources" ]]; then
      mapfile -t own < <(awk '/^URIs:/ { for (i = 2; i <= NF; i++) print $i }' "$sources")
      printf '%s\n' http://azure.archive.ubuntu.com/ubuntu/ "${own[@]}" |
        awk '!seen[$0]++ { printf "%s\tpriority:%d\n", $0, ++n }' > /etc/apt/mirrors.txt
      sed -i 's|^URIs: .*|URIs: mirror+file:/etc/apt/mirrors.txt|' "$sources"
    fi
    # WSL's kernel runs no AppArmor, so Ubuntu's restriction on user
    # namespaces is not there to turn on; no namespace at all is what a
    # restricted computer's unconfined program meets.
    if [[ "${INF_WSL_NAMESPACES:-open}" == blocked ]]; then
      printf 'user.max_user_namespaces = 0\n' > /etc/sysctl.d/60-infinitary-wsl.conf
      sysctl --quiet --load /etc/sysctl.d/60-infinitary-wsl.conf
    fi
    say "user namespaces for $WORKER: $(runuser -u "$WORKER" -- bash -c "$(declare -f namespace_probe); namespace_probe")"
    say "FUSE device: $([[ -c /dev/fuse ]] && echo present || echo missing)"
    ;;

  install)
    set -e
    packages="${INF_WSL_PACKAGES:?}"
    debs=("$packages"/*.deb)
    [[ ${#debs[@]} -eq 1 && -f "${debs[0]}" ]] || fail "Expected one Ubuntu package in the packages run's artifact."
    (cd "$packages" && sha256sum --check --strict --ignore-missing --quiet SHA256SUMS) ||
      fail "The packages differ from the packages run's SHA256SUMS."
    grep -q "  $(basename "${debs[0]}")\$" "$packages/SHA256SUMS" || fail "SHA256SUMS does not list the Ubuntu package."
    # apt's own user downloads nothing from a folder it cannot read.
    deb=/var/cache/infinitary-wsl.deb
    cp "${debs[0]}" "$deb"
    chmod 644 "$deb"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -q > "$EVIDENCE/apt-update.txt" 2>&1 || fail "apt could not read its package lists."
    apt-get install -y -q "$deb" > "$EVIDENCE/apt-install.txt" 2>&1 || fail "apt could not install the Ubuntu package."
    say "installed: $(dpkg-query -W -f '${Package} ${Version}' infinitary)"
    say "FUSE 2: $(dpkg-query -W -f '${db:Status-Status}' libfuse2t64 2> /dev/null || echo not-installed)"
    sandbox="$(stat -c '%A' /opt/infinitary/chrome-sandbox 2> /dev/null || echo missing)"
    say "the sandbox helper: $sandbox"
    ;;

  join)
    user_session
    link="${INF_WSL_LINK:?}"
    printf 'yes\n' | "$PROGRAM" work join --background "$EVIDENCE/background.txt" "$link" > "$EVIDENCE/join.txt" 2>&1
    code=$?
    say "join: exit $code; in the background: $(cat "$EVIDENCE/background.txt" 2> /dev/null || echo unknown)"
    exit "$code"
    ;;

  home)
    set -e
    source="${INF_WSL_SOURCE:?}"
    mkdir -p "$STAND_IN"
    # A clone made here has Linux line ends whatever the Windows checkout has.
    # The checkout's files belong to Windows' user, which git refuses to read
    # as another unless told it is safe. A clone's own `-c` never reaches the
    # upload-pack it starts for the source, so the setting goes in a config of
    # the clone's own that both read.
    printf '[safe]\n\tdirectory = *\n' > "$STAND_IN/clone.gitconfig"
    GIT_CONFIG_GLOBAL="$STAND_IN/clone.gitconfig" git clone --quiet --depth 1 "file://$source" "$STAND_IN/source"
    cd "$STAND_IN/source"
    export FETCH_PATIENCE_SECONDS=600
    bash scripts/fetch-without-credential.sh "${INF_WSL_NODE_URL:?}" "$STAND_IN/node.tar.xz"
    printf '%s  %s\n' "${INF_WSL_NODE_SHA256:?}" "$STAND_IN/node.tar.xz" | sha256sum --check --strict --quiet ||
      fail "Node's archive differs from the SHA-256 wsl.yml pins."
    mkdir -p "$STAND_IN/node"
    tar -xJf "$STAND_IN/node.tar.xz" -C "$STAND_IN/node" --strip-components 1
    rm -f "$STAND_IN/node.tar.xz"
    # The one pnpm package.json pins, as .github/actions/pnpm fetches it.
    manager="$(sed -nE 's/^[[:space:]]*"packageManager"[[:space:]]*:[[:space:]]*"([^"]*)".*$/\1/p' package.json | head -n 1)"
    version="${manager#pnpm@}"
    version="${version%%+*}"
    [[ "$manager" == pnpm@* && "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || fail "package.json names no pnpm version: $manager"
    bash scripts/fetch-without-credential.sh "https://registry.npmjs.org/pnpm/-/pnpm-$version.tgz" "$STAND_IN/pnpm.tgz"
    mkdir -p "$STAND_IN/pnpm"
    tar -xzf "$STAND_IN/pnpm.tgz" -C "$STAND_IN/pnpm"
    rm -f "$STAND_IN/pnpm.tgz"
    grep -Eq "\"version\"[[:space:]]*:[[:space:]]*\"${version//./\\.}\"" "$STAND_IN/pnpm/package/package.json" ||
      fail "The pnpm package is not version $version."
    pnpm=""
    for file in "$STAND_IN/pnpm/package/bin/pnpm.mjs" "$STAND_IN/pnpm/package/bin/pnpm.cjs"; do
      [[ -f "$file" ]] && pnpm="$file" && break
    done
    [[ -n "$pnpm" ]] || fail "The pnpm package has no bin/pnpm.mjs or bin/pnpm.cjs."
    # Some of the home's packages build a native part, with make and a C++
    # compiler Ubuntu's WSL image lacks; the package never uses either.
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends make g++ python3 \
      > "$EVIDENCE/stand-in-tools.txt" 2>&1 || fail "apt could not install the stand-in home's build tools."
    export PATH="$STAND_IN/node/bin:$PATH"
    # pnpm's own downloads get the waits .github/actions/pnpm gives a hosted machine's.
    export pnpm_config_fetch_timeout=600000 pnpm_config_fetch_retries=4
    started=$SECONDS
    if ! node "$pnpm" install --frozen-lockfile > "$EVIDENCE/stand-in-install.txt" 2>&1; then
      tail -n 40 "$EVIDENCE/stand-in-install.txt"
      fail "pnpm could not install the stand-in home's packages."
    fi
    say "stand-in home: Node $(node --version), pnpm $version, packages installed in $((SECONDS - started)) s"
    ;;

  check)
    # Diagnostic only: WSLg's read-only X socket folder stops Xvfb (INF-8182).
    mount -o remount,rw /tmp/.X11-unix && say "diag: /tmp/.X11-unix made writable"
    name="${INF_WSL_CHECK:?}"
    minutes="${INF_WSL_MINUTES:-30}"
    cd "$STAND_IN/source"
    spec="tests/wsl/$name.spec.ts"
    [[ -f "$spec" ]] || fail "This run's source has no check $spec."
    export PATH="$STAND_IN/node/bin:$PATH"
    export INF_WSL_EVIDENCE="$EVIDENCE" INF_WSL_SCRIPT="$STAND_IN/source/scripts/wsl-computer.sh"
    node node_modules/@playwright/test/cli.js test --config playwright.wsl.config.ts \
      --timeout "$((minutes * 60000))" "$spec"
    code=$?
    rm -rf "$EVIDENCE/check-results"
    cp -a test-results "$EVIDENCE/check-results" 2> /dev/null
    exit "$code"
    ;;

  sample)
    user_session
    state="$EVIDENCE/sample-state"
    seen=0 absent=0 count=0
    [[ -f "$state" ]] && read -r seen absent count < "$state"
    count=$((count + 1))
    now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    installed="$(installed_file)"
    label="" unit="" app="" active="" pid="" args="" program=""
    if [[ -n "$installed" ]]; then
      label="$(installed_field "$installed" service.label)"
      unit="$(installed_field "$installed" service.file)"
      app="$(installed_field "$installed" app)"
    fi
    if [[ -n "$label" ]]; then
      active="$(systemctl --user show -p ActiveState --value "$label" 2> /dev/null)"
      pid="$(systemctl --user show -p MainPID --value "$label" 2> /dev/null)"
      [[ -n "$pid" && "$pid" != 0 && -r "/proc/$pid/cmdline" ]] && args="$(tr '\0' ' ' < "/proc/$pid/cmdline")"
      program="$(systemctl --user show -p ExecStart --value "$label" 2> /dev/null | sed -n 's/^{ path=\([^ ;]*\).*/\1/p' | head -n 1)"
    fi
    sandbox_off=no
    pgrep -u "$WORKER" -f -- '--no-sandbox' > /dev/null && sandbox_off=yes
    # The program the service starts, read from its unit: an AppImage's
    # running process is its mounted inside, which names neither file.
    runs=none
    if [[ "$program" == "$PROGRAM" ]]; then
      runs=package
    elif [[ "$program" == "$HOME"/* ]]; then
      runs=own-copy
    elif [[ -n "$program" ]]; then
      runs=other
    fi
    mounted=no
    grep -q '/\.mount_' /proc/mounts && mounted=yes
    {
      say "== $now sample $count"
      say "installed.json: ${installed:-none}"
      [[ -n "$installed" ]] && cat "$installed" && echo
      say "service: ${label:-none} ($active), starts $program, main process $pid: $args"
      say "AppImage mounted: $mounted"
      [[ -n "$unit" && -f "$unit" ]] && say "unit $(sha256sum "$unit" | cut -c1-16):" && cat "$unit"
      say "kept copy: ${app:-none}"
      systemctl --user list-units --all --plain --no-legend --type=service,timer 2> /dev/null
      ps -u "$WORKER" -o pid=,ppid=,etime=,args= 2> /dev/null
      say "package: $(dpkg-query -W -f '${Version}' infinitary 2> /dev/null)"
    } >> "$EVIDENCE/samples.txt"
    if [[ -n "$installed" || -n "$label" ]]; then
      seen=1 absent=0
    else
      absent=$((absent + 1))
    fi
    echo "$seen $absent $count" > "$state"
    say "$now · service ${active:-none} · runs ${runs} · AppImage mounted ${mounted} · --no-sandbox ${sandbox_off} · package $(dpkg-query -W -f '${Version}' infinitary 2> /dev/null || echo none)"
    # Three looks in a row with nothing set up, after one that had it: the
    # home removed this computer (docs/helper.md, "Leaving").
    if ((seen == 1 && absent >= 3)); then
      say "The work is gone from this computer: its home removed it."
      exit 3
    fi
    ;;

  record-user)
    user_session
    out="$EVIDENCE/end"
    mkdir -p "$out/units"
    {
      say "program: $("$PROGRAM" work version 2>&1 | head -n 1)"
      say "command: $(command -v infinitary || echo none) $(infinitary work version 2>&1 | head -n 1)"
      say "user namespaces: $(namespace_probe)"
      say "FUSE device: $([[ -c /dev/fuse ]] && echo present || echo missing)"
      say "FUSE 2 library: $(/sbin/ldconfig -p | grep -c 'libfuse.so.2 ')"
      say "installed.json: $(installed_file)"
    } > "$out/facts.txt"
    installed="$(installed_file)"
    if [[ -n "$installed" ]]; then
      cp "$installed" "$out/installed.json"
      # What the work's service wrote, which its unit appends beside installed.json.
      cp "$(dirname "$installed")/service.log" "$out/service.log" 2> /dev/null
    fi
    cp -a "$HOME/.config/systemd/user/." "$out/units/" 2> /dev/null
    "$PROGRAM" work status > "$out/status.txt" 2>&1
    systemctl --user list-units --all --no-pager > "$out/user-units.txt" 2>&1
    systemctl --user list-timers --all --no-pager > "$out/user-timers.txt" 2>&1
    journalctl --user --no-pager -o short-iso > "$out/user-journal.txt" 2>&1
    ps -u "$WORKER" -o pid,ppid,etime,args > "$out/processes.txt" 2>&1
    find "$HOME" -maxdepth 6 \( -name '*.AppImage' -o -name 'installed.json' \) -printf '%TY-%Tm-%TdT%TH:%TM %s %p\n' > "$out/copies.txt" 2>&1
    cat "$out/facts.txt"
    ;;

  record-root)
    out="$EVIDENCE/end"
    mkdir -p "$out"
    {
      say "package: $(dpkg-query -W -f '${Package} ${Version} ${db:Status-Status}' infinitary 2>&1)"
      say "FUSE 2 package: $(dpkg-query -W -f '${Package} ${Version} ${db:Status-Status}' libfuse2t64 2>&1)"
      say "the sandbox helper: $(stat -c '%A %U' /opt/infinitary/chrome-sandbox 2>&1)"
      say "user.max_user_namespaces: $(sysctl -n user.max_user_namespaces)"
      say "linger: $(loginctl show-user "$WORKER" -p Linger --value 2>&1)"
      say "sudo runs: $(journalctl _COMM=sudo --no-pager -q 2> /dev/null | grep -c 'COMMAND=')"
    } > "$out/system-facts.txt"
    journalctl --no-pager -o short-iso > "$out/system-journal.txt" 2>&1
    cp /var/log/dpkg.log "$out/dpkg.log" 2> /dev/null
    cp /var/log/apt/history.log "$out/apt-history.log" 2> /dev/null
    chown -R "$WORKER" "$out"
    cat "$out/system-facts.txt"
    ;;

  seal)
    set -e
    sealed="${INF_WSL_SEALED:?}"
    key="${INF_WSL_KEY:?}"
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    printf '%s\n' "$key" | openssl base64 -d -A > "$work/key.pem"
    openssl pkey -pubin -in "$work/key.pem" -noout 2> /dev/null || fail "evidence_key is not an RSA public key's PEM file in base64."
    tar -C "$(dirname "$EVIDENCE")" -czf "$work/evidence.tar.gz" "$(basename "$EVIDENCE")"
    # A fresh key for the archive, which only the private key opens.
    openssl rand -hex 32 > "$work/secret"
    mkdir -p "$sealed"
    openssl pkeyutl -encrypt -pubin -inkey "$work/key.pem" -pkeyopt rsa_padding_mode:oaep \
      -in "$work/secret" -out "$sealed/evidence.key"
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -salt \
      -in "$work/evidence.tar.gz" -out "$sealed/evidence.tar.gz.enc" -pass "file:$work/secret"
    say "sealed: $(wc -c < "$sealed/evidence.tar.gz.enc" | tr -d ' ') bytes"
    ;;

  keep)
    set -e
    kept="${INF_WSL_KEPT:?}"
    stage="$(mktemp -d)"
    trap 'rm -rf "$stage"' EXIT
    cp -r "$EVIDENCE/." "$stage/"
    # Windows cannot read a Linux link, such as an enabled unit's, and the
    # upload stops at one: each becomes a file naming where it pointed.
    find "$stage" -type l -print0 | while IFS= read -r -d '' link; do
      target="$(readlink "$link")"
      rm "$link"
      printf 'link to %s\n' "$target" > "$link"
    done
    mkdir -p "$kept"
    cp -r "$stage/." "$kept/"
    say "kept: $(find "$kept" -type f | wc -l | tr -d ' ') files"
    ;;

  *)
    fail "Unknown phase: $PHASE"
    ;;
esac

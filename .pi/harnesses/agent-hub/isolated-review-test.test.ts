import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runIsolatedReviewTest } from "./isolated-review-test.ts";

function fixture(t: { after: (cleanup: () => void) => void }) {
 const root = mkdtempSync(join(tmpdir(), "fleet-review-test-"));
 t.after(() => rmSync(root, { recursive: true, force: true }));
 const cwd = join(root, "repo");
 mkdirSync(cwd);
 const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
 git("init", "-q");
 writeFileSync(join(cwd, "Cargo.toml"), '[package]\nname = "fleet_fixture"\nversion = "0.1.0"\nedition = "2021"\n');
 mkdirSync(join(cwd, "src"));
 const hostIpc = process.platform === "linux" ? readlinkSync("/proc/self/ns/ipc") : "";
 writeFileSync(join(cwd, "src/lib.rs"), `
#[test]
fn isolated() {
    use std::{env, fs, net::{TcpListener, TcpStream}, path::Path, process::Command};
    assert!(fs::write("/workspace/cannot-write", "").is_err());
    assert!(!Path::new("/workspace/.git").exists());
    assert!(!Path::new("/run/dbus/system_bus_socket").exists());
    assert!(!Path::new("/run/docker.sock").exists());
    assert!(env::var("DBUS_SESSION_BUS_ADDRESS").is_err());
    assert!(env::var("FLEET_FIXTURE_SECRET").is_err());
    assert_ne!(fs::read_link("/proc/self/ns/ipc").unwrap(), Path::new(${JSON.stringify(hostIpc)}));
    let network = fs::read_to_string("/proc/net/dev").unwrap();
    assert_eq!(network.lines().skip(2).map(|line| line.split(':').next().unwrap().trim()).collect::<Vec<_>>(), ["lo"]);
    assert!(TcpStream::connect("192.0.2.1:80").is_err());
    let loopback = TcpListener::bind("127.0.0.1:0").unwrap();
    assert!(TcpStream::connect(loopback.local_addr().unwrap()).is_ok());
    for dir in ["/tmp", "/dev/shm"] {
        fs::write(format!("{dir}/fleet-private"), "").unwrap();
        assert_eq!(Command::new("stat").args(["-f", "-c", "%T", dir]).output().unwrap().stdout, b"tmpfs\\n");
    }
    assert_eq!(env::var("CARGO_TARGET_DIR").unwrap(), "/target");
    assert!(Path::new("/target/debug").is_dir());
    let limits = fs::read_to_string("/proc/self/limits").unwrap();
    assert!(limits.lines().any(|line| line.starts_with("Max locked memory") && line.contains("67108864")));
}
`);
 writeFileSync(join(cwd, "Cargo.lock"), 'version = 3\n\n[[package]]\nname = "fleet_fixture"\nversion = "0.1.0"\n');
 git("add", ".");
 git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "fixture");
 return { cwd, tempRoot: root, command: "cargo test --locked --offline", scopes: [], onData: (_data: Buffer) => {} };
}

test("missing isolation reports a non-launch and never runs the command on the host", async t => {
 const result = await runIsolatedReviewTest({ ...fixture(t), image: "" });
 assert.equal(result.exitCode, null);
 assert.equal(result.notRunReason, "isolation_unavailable");
 assert.match(result.detail!, /image/i);
});

const image = process.env.AGENT_FLEET_TEST_REVIEW_IMAGE;
test("real Docker runner compiles and executes a Rust test inside the required namespaces", { skip: !image && "set AGENT_FLEET_TEST_REVIEW_IMAGE to a local Rust image" }, async t => {
 const options = fixture(t);
 const previous = process.env.FLEET_FIXTURE_SECRET;
 process.env.FLEET_FIXTURE_SECRET = "host-only";
 t.after(() => { if (previous === undefined) delete process.env.FLEET_FIXTURE_SECRET; else process.env.FLEET_FIXTURE_SECRET = previous; });
 const log: Buffer[] = [];
 const result = await runIsolatedReviewTest({ ...options, image: image!, onData: data => log.push(data) });
 assert.equal(result.exitCode, 0, result.detail ?? Buffer.concat(log).toString());
 assert.match(Buffer.concat(log).toString(), /1 passed/);
 assert.match(result.source!.fingerprint, /^[a-f0-9]{64}$/);
 assert.match(result.source!.revisions[0].head, /^[a-f0-9]{40}$/);
});

test("compile-only and zero-test Cargo invocations do not yield a successful receipt", { skip: !image }, async t => {
 const options = fixture(t);
 const compileOnly = await runIsolatedReviewTest({ ...options, image: image!, command: options.command + " --no-run" });
 assert.equal(compileOnly.exitCode, null);
 assert.equal(compileOnly.notRunReason, "unsupported_command");
 // Cargo prints build-script warnings on stderr even when the filter selects no tests.
 writeFileSync(join(options.cwd, "build.rs"), 'fn main() { println!("cargo:warning=previous test result: ok. 1 passed; 0 failed; 0 ignored"); }');
 const filtered = await runIsolatedReviewTest({ ...options, image: image!, command: options.command + " no_such_test" });
 assert.equal(filtered.exitCode, null);
 assert.match(filtered.detail!, /without reporting any executed tests/);
});

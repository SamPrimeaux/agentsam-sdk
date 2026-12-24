import unittest

from agentsam_sdk.runtime.container_native import (
    ContainerError, ContainerService, OPERATIONS, validate_spec,
)


class FakeBackend:
    def __init__(self, provider, ready=True, containers=None):
        self.provider, self.ready = provider, ready
        self.containers = containers or {}
        self.calls = []

    def status(self):
        return {"provider": self.provider, "ready": self.ready,
                "state": "ready" if self.ready else "not_installed",
                "canPrepare": False, "detail": "missing", "remediation": "install it"}

    def prepare(self):
        self.ready = True

    def list(self):
        return list(self.containers.values())

    def inspect(self, cid):
        if cid not in self.containers:
            raise RuntimeError("no such container")
        return self.containers[cid]

    def create(self, spec):
        self.calls.append(("create", spec))
        cid = spec.get("name") or "created1"
        self.containers[cid] = {"id": cid, "provider": self.provider,
                                "image": spec["image"], "state": "created", "managed": True}
        return cid

    def start(self, cid):
        self.containers[cid]["state"] = "running"

    def stop(self, cid):
        self.containers[cid]["state"] = "stopped"

    def delete(self, cid, force):
        del self.containers[cid]

    def logs(self, cid, tail):
        return "\n".join(f"line{i}" for i in range(tail))

    def shell_command(self, cid, shell):
        return [self.provider, "exec", "-it", cid, shell]


def running(cid="box1", provider="docker"):
    return {"id": cid, "provider": provider, "image": "node:22", "state": "running", "managed": True}


class ContainerParityTests(unittest.TestCase):
    def test_operations_match_go_set(self):
        self.assertEqual(OPERATIONS, (
            "container.list", "container.inspect", "container.create",
            "container.start", "container.stop", "container.delete",
            "container.connect", "container.logs"))

    def test_list_reports_providers_truthfully(self):
        svc = ContainerService([FakeBackend("apple_container", ready=False),
                                FakeBackend("docker", containers={"box1": running()})])
        result = svc.invoke("container.list", {})
        self.assertEqual([c["id"] for c in result["containers"]], ["box1"])
        states = {p["provider"]: p["state"] for p in result["providers"]}
        self.assertEqual(states, {"apple_container": "not_installed", "docker": "ready"})
        caps = svc.capabilities()
        self.assertTrue(caps["container"] and caps["container.docker"])
        self.assertFalse(caps["container.apple_container"])

    def test_create_keepalive_and_start(self):
        backend = FakeBackend("docker")
        svc = ContainerService([backend])
        result = svc.invoke("container.create", {"name": "box1", "image": "node:22-bookworm"})
        self.assertEqual(result["container"]["state"], "running")
        self.assertEqual(backend.calls[0][1]["command"], ["tail", "-f", "/dev/null"])

    def test_create_ambiguous_provider_required(self):
        svc = ContainerService([FakeBackend("apple_container"), FakeBackend("docker")])
        with self.assertRaises(ContainerError) as ctx:
            svc.invoke("container.create", {"image": "node:22"})
        self.assertEqual(ctx.exception.code, "container_provider_required")

    def test_create_no_substrate_unavailable(self):
        svc = ContainerService([FakeBackend("docker", ready=False)])
        with self.assertRaises(ContainerError) as ctx:
            svc.invoke("container.create", {"image": "node:22"})
        self.assertEqual(ctx.exception.code, "container_provider_unavailable")
        self.assertIn("install it", ctx.exception.message)

    def test_lifecycle_logs_delete(self):
        svc = ContainerService([FakeBackend("docker", containers={"box1": running()})])
        self.assertEqual(svc.invoke("container.stop", {"id": "box1"})["container"]["state"], "stopped")
        self.assertEqual(svc.invoke("container.start", {"id": "box1"})["container"]["state"], "running")
        logs = svc.invoke("container.logs", {"id": "box1", "tail": 3})
        self.assertEqual(logs["logs"].splitlines(), ["line0", "line1", "line2"])
        self.assertTrue(svc.invoke("container.delete", {"id": "box1"})["deleted"])
        with self.assertRaises(ContainerError) as ctx:
            svc.invoke("container.inspect", {"id": "box1"})
        self.assertEqual(ctx.exception.code, "container_not_found")

    def test_connect_requires_running_and_mints_pty(self):
        seen = {}
        def pty_create(cwd, cols, rows, argv):
            seen.update(cwd=cwd, argv=argv)
            return {"id": "pty_abc", "state": "running"}
        svc = ContainerService([FakeBackend("docker", containers={"box1": running()})],
                               pty_create=pty_create)
        result = svc.invoke("container.connect", {"id": "box1"})
        self.assertEqual(result["attach"], "/v1/pty/sessions/pty_abc")
        self.assertEqual(seen["argv"], ["docker", "exec", "-it", "box1", "/bin/sh"])
        stopped = running(); stopped["state"] = "stopped"
        svc2 = ContainerService([FakeBackend("docker", containers={"box1": stopped})],
                                pty_create=pty_create)
        with self.assertRaises(ContainerError) as ctx:
            svc2.invoke("container.connect", {"id": "box1"})
        self.assertEqual(ctx.exception.code, "container_not_running")

    def test_validation_rejects_option_injection(self):
        for spec in ({"image": "-evil"}, {"image": "node:22", "name": "-x"},
                     {"image": "node:22", "mounts": [{"source": "relative", "target": "/x"}]},
                     {"image": "node:22", "ports": [{"hostPort": "0", "containerPort": "80"}]},
                     {"image": "node:22", "labels": {"agentsam.managed": "false"}}):
            with self.assertRaises(ContainerError):
                validate_spec(spec)


if __name__ == "__main__":
    unittest.main()

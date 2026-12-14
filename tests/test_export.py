"""Local-only transfer regression tests with simulated removable storage."""
import http.client
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
if os.name == "nt":
    from types import ModuleType
    sys.modules.setdefault("pwd", ModuleType("pwd"))
from py_modules import export_manager as em, transfer_server as ts


class ExportTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.src = self.root / "Videos"
        self.src.mkdir()
        self.video = self.src / "Prueba 1.mp4"
        self.video.write_bytes(b"123456789"*200000)
        (self.src / "private.mkv").write_bytes(b"secret")
        self.manager = em.Exports()
        self.addCleanup(self.manager.stop)

    def start(self, dest=None):
        return self.manager.start([str(self.video)], [self.src], dest, lambda p: "data:image/jpeg;base64,YWJj")

    @patch.object(ts, "address", return_value=("wifi","127.0.0.1","127.0.0.1/8"))
    def test_session(self, address):
        self.assertIsNone(self.manager.share)
        state = self.start()
        s = self.manager.share
        s.metadata[0] = {}
        def request(path, cookie="", key=None, **headers):
            conn = http.client.HTTPConnection(*s.server.server_address, timeout=3)
            try:
                conn.request("POST" if key else "GET",path,"key="+key if key else None,{"Cookie":cookie,**headers})
                res=conn.getresponse()
                return res.status,res.read(),res.getheader("Set-Cookie","").split(";")[0]
            finally:
                conn.close()
        self.assertEqual(request("/file/0")[0],403)
        self.assertEqual(request("/login",key="wrong")[0],403)
        self.assertEqual(request("/login",key=state["pin"],Origin="http://example.invalid")[0],403)
        self.assertEqual(request("/login",key=state["pin"],Origin=s.url)[0],303)
        cookie=request("/login",key=s.token)[2]
        self.assertTrue(cookie)
        self.assertNotIn(b"private",request("/",cookie)[1])
        for route in ["/file/1","/../private.mkv","/file/0?path=private.mkv","/thumb/1"]:
            self.assertEqual(request(route,cookie)[0],404)
        self.assertEqual(request("/thumb/0",cookie)[1],b"abc")
        self.assertEqual(request("/file/0",cookie,Range="bytes=1-3")[:2],(206,b"234"))
        with self.assertRaises(ValueError):
            self.manager.guard([self.video])
        self.assertEqual(request("/file/0",cookie)[1],self.video.read_bytes())
        self.assertTrue(s.closed.wait(1))
        self.assertEqual(self.manager.status()["mode"],"sent")
        self.start()
        s=self.manager.share
        cookie=request("/login",key=s.token)[2]
        with zipfile.ZipFile(io.BytesIO(request("/all",cookie)[1])) as z:
            self.assertEqual(len(z.namelist()),1)
            self.assertEqual(z.read(z.namelist()[0]),self.video.read_bytes())
        self.assertTrue(s.closed.wait(1))
        self.assertEqual(self.manager.status()["mode"],"sent")
        with self.assertRaises(OSError):
            request("/file/0",cookie)
        self.start()
        s=self.manager.share
        self.assertEqual(request("/file/0",cookie)[0],403)
        s.last-=601
        self.assertTrue(s.closed.wait(4))

    @patch.object(ts, "address", return_value=("wifi","127.0.0.1","127.0.0.1/8"))
    def test_multiple_and_resume(self, address):
        videos = [str(self.video), str(self.src/"private.mkv")]
        self.manager.start(videos,[self.src],None,None)
        s=self.manager.share
        def get(i, method="GET", **headers):
            c=http.client.HTTPConnection(*s.server.server_address,timeout=3)
            try:
                headers["Cookie"]=f"deckrec{s.server.server_port}={s.token}"
                c.request(method,f"/file/{i}",headers=headers)
                return c.getresponse().read()
            finally:
                c.close()
        self.assertEqual(get(0), self.video.read_bytes())
        self.assertEqual(get(0), self.video.read_bytes())
        get(1,"HEAD")
        self.assertEqual(get(1,Range="bytes=0-2"),b"sec")
        self.assertEqual(get(1,Range="bytes=1-3"),b"ecr")
        self.assertEqual(get(1,Range="bytes=5-"),b"t")
        self.assertEqual(s.status()["completed"],1)
        self.assertEqual(get(1,Range="bytes=4-"),b"et")
        self.assertTrue(s.closed.wait(1))
        self.assertEqual(s.status()["mode"],"sent")

    def test_ntfs_targets(self):
        from pathlib import PurePosixPath
        from types import SimpleNamespace
        class Mount(PurePosixPath):
            def resolve(self): return self
            def exists(self): return False
            def is_symlink(self): return False
            def read_text(self):
                return (r"/dev/sda1 /run/media/user/usb/My\040Disk ntfs3 rw,nosuid 0 0" + "\n"
                        "ntfs-3g /media/USB fuseblk ro 0 0\n"
                        "/dev/nvme0n1p1 / ext4 rw 0 0")
        unplugged = dict(name="/dev/sdb1",fstype="ntfs",mountpoints=[None])
        with patch.object(em,"Path",Mount), patch.object(em,"_volumes",return_value=[unplugged]), \
             patch.object(em.os,"access",return_value=True), patch.object(em.shutil,"disk_usage",return_value=SimpleNamespace(free=100)):
            disks={d["label"]:d for d in em.targets()}
        self.assertEqual(len(disks),3)
        self.assertTrue(disks["My Disk"]["writable"])
        self.assertFalse(disks["USB"]["writable"])
        self.assertTrue(disks["/dev/sdb1"]["unmounted"])

    @patch.object(em, "_volumes")
    @patch.object(em, "targets")
    @patch.object(Path, "is_block_device", return_value=True)
    @patch.object(em.subprocess, "run")
    def test_volume_management(self, run, block, targets, volumes):
        device = dict(name="/dev/sda1", uuid="ABCD", fstype="ntfs", type="part",
                      manageable=True, mountpoints=[None], ro=False)
        volumes.return_value = [device]
        identity = em._identity(device)
        run.return_value.returncode = 0
        targets.return_value = [dict(identity=identity, writable=True)]
        with self.assertRaisesRegex(ValueError,"REMOVED"):
            em.change_mount("/dev/sda1:OTHER", True)
        run.assert_not_called()
        self.assertTrue(em.change_mount(identity, True)[0]["writable"])
        self.assertIn("rw", run.call_args.args[0])
        device["mountpoints"] = ["/run/media/deck/External"]
        run.reset_mock()
        targets.return_value = [dict(identity=identity, unmounted=True)]
        em.change_mount(identity, False)
        self.assertEqual(run.call_args_list[0].args[0], ["/usr/bin/sync","-f","/run/media/deck/External"])
        self.assertIn("unmount", run.call_args.args[0])
        self.assertNotIn("--force", run.call_args.args[0])
        run.return_value.returncode = 1
        with self.assertRaisesRegex(ValueError,"UNMOUNT_FAILED"):
            em.change_mount(identity, False)
        device["mountpoints"] = ["/"]
        with self.assertRaisesRegex(ValueError,"CHANGED"):
            em.change_mount(identity, False)
        device["manageable"] = False
        self.assertIsNone(em._identity(device))

    @patch.object(em.Path, "stat")
    def test_external_without_uuid(self, stat):
        stat.return_value.st_rdev=17
        stat.return_value.st_ino=234
        v=dict(manageable=True, name="/dev/sdb1", type="part", fstype="ntfs", uuid=None)
        self.assertEqual(em._identity(v), "/dev/sdb1:17:234")
        v.update(name="/dev/mmcblk0p1", fstype="ext4")
        self.assertIsNotNone(em._identity(v))
        v["manageable"]=False
        self.assertIsNone(em._identity(v))

    def test_scope(self):
        for folder in [self.root,self.src/"sub"]:
            folder.mkdir(exist_ok=True)
            p=folder/"outside.mp4"
            p.write_bytes(b"x")
            with self.assertRaises(ValueError):
                self.manager.start([str(p)],[self.src],None,None)
        self.assertIsNone(self.manager.share)

    @patch.object(em,"chown_user_file")
    @patch.object(em,"ensure_user_dir")
    @patch.object(em,"targets")
    def test_disk(self,targets,*args):
        dest=self.root/"DeckRec"
        dest.mkdir()
        old=dest/self.video.name
        old.write_bytes(b"old")
        disk=dict(path=str(dest),fs="ext4",free=1)
        targets.return_value=[disk]
        with self.assertRaisesRegex(ValueError,"SPACE"):
            self.start(str(dest))
        disk["writable"]=False
        with self.assertRaisesRegex(ValueError,"READ_ONLY"):
            self.start(str(dest))
        disk["writable"]=True
        disk["free"]=10**10
        self.start(str(dest))
        self.manager.worker.join(5)
        self.assertEqual(self.manager.status()["mode"],"done")
        self.assertEqual(old.read_bytes(),b"old")
        self.assertEqual((dest/"Prueba 1 (1).mp4").read_bytes(),self.video.read_bytes())
        self.assertFalse(list(dest.glob("*.part")))


if __name__ == "__main__":
    unittest.main()

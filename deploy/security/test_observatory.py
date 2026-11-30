import importlib.util
from pathlib import Path
import sqlite3, tempfile, time, unittest
from observatory_proxy import patch

s = importlib.util.spec_from_file_location(
    "collector", Path(__file__).with_name("collect-audit.py")
)
c = importlib.util.module_from_spec(s)
s.loader.exec_module(c)


class AuditTests(unittest.TestCase):
    def test_proxy_scope_and_privacy(self):
        source = (
            "global\n    log /dev/log local0\n"
            + "".join(
                f"frontend front{i}\n    mode http\n    option httplog\n    acl portal_path path /\n    acl portal_path path_beg /notes/\n    http-request redirect scheme https if !{{ ssl_fc }}\n"
                for i in range(3)
            )
            + "backend untouched\n    mode http\n"
        )
        out = patch(source)
        self.assertEqual(patch(out), out)
        self.assertIn("backend untouched\n    mode http\n", out)
        self.assertEqual(out.count('log-format "portal_audit'), 3)
        self.assertNotIn("%HU", out)
        self.assertNotIn("req.hdr(Authorization)", out)
        self.assertIn("if audit_cf { req.hdr_ip(CF-Connecting-IP)", out)
        self.assertLess(
            out.index("set-var(txn.audit_ip)"), out.index("http-request redirect")
        )

    def test_parser_no_sensitive_data(self):
        line = f"prefix portal_audit site=1 at={int(time.time())} ip=2001:db8::1 kind=probe route=sensitive-path-probe status=404 method=GET\n"
        self.assertEqual(c.parse(line)[1], "probe")
        self.assertEqual(c.parse(line)[2], "2001:db8::1")
        self.assertIsNone(c.parse(line.replace("site=1", "site=0")))
        self.assertIsNone(
            c.parse(
                line.replace(
                    "route=sensitive-path-probe", "route=/secret?token=private"
                )
            )
        )
        self.assertEqual(
            c.parse(line.replace("kind=probe", "kind=request"))[1], "request_rejected"
        )
        self.assertIsNone(
            c.parse(
                line.replace("kind=probe", "kind=request").replace(
                    "status=404", "status=200"
                )
            )
        )

    def test_import_is_idempotent_and_rotation_preserves_events(self):
        with tempfile.TemporaryDirectory() as folder:
            d = Path(folder)
            db = d / "portal.db"
            log = d / "audit.log"
            state = d / "cursor.json"
            conn = sqlite3.connect(db)
            conn.executescript(
                'CREATE TABLE audit_events(id INTEGER PRIMARY KEY,source TEXT UNIQUE,at INT,kind TEXT,ip TEXT,route TEXT DEFAULT "",method TEXT DEFAULT "",status INT DEFAULT 0);CREATE TABLE audit_meta(key TEXT PRIMARY KEY,value TEXT);'
            )
            conn.close()
            line = f"portal_audit site=1 at={int(time.time())} ip=203.0.113.1 kind=visit route=/notes/ status=200 method=GET\n"
            log.write_text(line)
            c.collect(str(db), str(log), str(state))
            c.collect(str(db), str(log), str(state))
            log.rename(d / "audit.log.1")
            log.write_text(line)
            c.collect(str(db), str(log), str(state))
            conn = sqlite3.connect(db)
            self.assertEqual(
                conn.execute("SELECT count(*) FROM audit_events").fetchone()[0], 2
            )
            conn.close()

            # A partially flushed syslog record must be imported exactly once later.
            with log.open("a") as stream:
                stream.write(line.rstrip("\n"))
            c.collect(str(db), str(log), str(state))
            with log.open("a") as stream:
                stream.write("\n")
            c.collect(str(db), str(log), str(state))
            conn = sqlite3.connect(db)
            self.assertEqual(
                conn.execute("SELECT count(*) FROM audit_events").fetchone()[0], 3
            )
            conn.close()

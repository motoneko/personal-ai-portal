import unittest
from remote_cache import patch

class CacheTests(unittest.TestCase):
    def test_only_existing_cache_rules_change(self):
        rule='    http-response set-header Cache-Control "no-store" unless { res.hdr(X-Portal-Cache) -m str immutable }\n'
        source='frontend tls\n'+rule*3+'    use_backend sub2api if api_route\n'
        updated=patch(source)
        self.assertEqual(updated.count('immutable revalidate'),3)
        self.assertEqual(updated.replace('immutable revalidate','immutable'),source)
        self.assertEqual(patch(updated),updated)
    def test_unknown_topology_fails_closed(self):
        for source in ['', 'http-response set-header Cache-Control "no-store"\n'*3]:
            with self.assertRaises(ValueError):patch(source)

import unittest
from private_site import configure

class PrivateSiteTests(unittest.TestCase):
    def test_keeps_api_and_other_routes(self):
        block=('frontend public\n    bind :443\n    use_backend transport if transport_path\n'
               '    use_backend personal_ai_portal if sub2api_host portal_path\n'
               '    use_backend sub2api_app if sub2api_host\n    default_backend reject\n')
        new=configure(block+'frontend http\n'+block.split('\n',1)[1]+'backend sub2api_app\n')
        self.assertEqual(new.count('acl sub2api_api_path path /v1\n'),2)
        self.assertEqual(new.count('acl sub2api_api_path path_beg /v1/\n'),2)
        self.assertEqual(new.count('use_backend sub2api_app if sub2api_host\n'),2)
        self.assertEqual(new.count('use_backend transport if transport_path\n'),2)
        self.assertIn('if sub2api_host !sub2api_api_path',new)
        self.assertEqual(configure(new),new)
    def test_missing_routes_rejected(self):
        for text in ['frontend a\n','frontend a\n    use_backend personal_ai_portal if sub2api_host portal_path\n']:
            with self.assertRaises(ValueError):configure(text)

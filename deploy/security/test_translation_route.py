import unittest
from translation_route import add_route


class TranslationRouteTests(unittest.TestCase):
    def test_preserves_routes_and_is_idempotent(self):
        old = ('    acl portal_path path / /notes /quant /ios\n'
               '    acl portal_path path_beg /notes/ /quant/ /ios/ # existing\n'
               '    use_backend sub2api if api_route\n')
        new = add_route(old)
        self.assertIn('/notes /quant /ios /translate\n', new)
        self.assertIn('/notes/ /quant/ /ios/ /translate/ # existing\n', new)
        self.assertIn('use_backend sub2api if api_route', new)
        self.assertEqual(add_route(new), new)

    def test_missing_portal_acl_fails_closed(self):
        with self.assertRaises(ValueError):
            add_route('frontend public\n')


if __name__ == '__main__':
    unittest.main()

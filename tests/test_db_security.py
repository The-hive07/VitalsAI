import os
import tempfile
import unittest
from unittest.mock import patch

from server import DatabaseUnavailable, connect_database


class DatabaseConnectionSecurityTests(unittest.TestCase):
    def setUp(self):
        self.environment = {
            "DB_HOST": "db.example.test",
            "DB_PORT": "3306",
            "DB_NAME": "vital_ai",
            "DB_USER": "vital_ai_app",
            "DB_PASSWORD": "test-password",
            "DB_SSL_CA": "",
        }

    def test_remote_connection_requires_a_trusted_ca(self):
        with patch.dict(os.environ, self.environment), patch("server.mysql.connector.connect") as connect:
            with self.assertRaisesRegex(DatabaseUnavailable, "DB_SSL_CA"):
                connect_database()

        connect.assert_not_called()

    def test_remote_connection_verifies_ca_and_server_identity(self):
        with tempfile.NamedTemporaryFile() as ca_file:
            self.environment["DB_SSL_CA"] = ca_file.name
            with patch.dict(os.environ, self.environment), patch("server.mysql.connector.connect") as connect:
                connect_database()

        options = connect.call_args.kwargs
        self.assertEqual(options["ssl_ca"], ca_file.name)
        self.assertTrue(options["ssl_verify_cert"])
        self.assertTrue(options["ssl_verify_identity"])

    def test_local_loopback_connection_does_not_require_a_ca(self):
        self.environment["DB_HOST"] = "127.0.0.1"
        with patch.dict(os.environ, self.environment), patch("server.mysql.connector.connect") as connect:
            connect_database()

        self.assertEqual(connect.call_args.kwargs["host"], "127.0.0.1")
        self.assertNotIn("ssl_ca", connect.call_args.kwargs)


if __name__ == "__main__":
    unittest.main()

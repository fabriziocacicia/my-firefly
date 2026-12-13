import contextlib
import io
import logging
import re
import tempfile
import unittest
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy import create_engine

from app.core.config import Settings
from app.core.logging_config import configure_logging
from app.main import run_db_migrations


class AppLoggingTests(unittest.TestCase):
    def setUp(self):
        app_logger, root = logging.getLogger("app"), logging.getLogger()
        saved = (app_logger.handlers[:], app_logger.level, app_logger.propagate, root.handlers[:], root.level)

        def restore():
            app_logger.handlers, app_logger.level, app_logger.propagate, root.handlers, root.level = saved

        self.addCleanup(restore)

    def test_app_info_lines_reach_stderr_once_with_timestamp_level_and_logger_after_migrations(self):
        stderr = io.StringIO()
        with tempfile.TemporaryDirectory() as tmpdir, contextlib.redirect_stderr(stderr):
            configure_logging("INFO")
            engine = create_engine(f"sqlite:///{Path(tmpdir) / 'companion.db'}")
            run_db_migrations(engine)
            engine.dispose()
            logging.getLogger("app.services.firefly_deletions").info("Staging receipt deletion: receipt_id=2")

        output = stderr.getvalue()
        self.assertIn("[alembic.runtime.migration]", output)
        self.assertEqual(output.count("Staging receipt deletion"), 1, output)
        self.assertRegex(
            output,
            re.compile(
                r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} INFO app\.services\.firefly_deletions: "
                r"Staging receipt deletion: receipt_id=2$",
                re.MULTILINE,
            ),
        )

    def test_log_level_setting_is_case_insensitive_and_rejects_unknown_levels(self):
        self.assertEqual(Settings(LOG_LEVEL="warning").LOG_LEVEL, "WARNING")
        with self.assertRaises(ValidationError):
            Settings(LOG_LEVEL="verbose")


if __name__ == "__main__":
    unittest.main()

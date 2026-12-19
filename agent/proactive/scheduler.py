import logging
import os
from typing import List
from apscheduler.schedulers.background import BackgroundScheduler
from agent.api.events import event_broadcaster
from agent.proactive.scanner import ProactiveScanner, proactive_scanner
from agent.db.alerts_repo import AlertsRepository, alerts_repo
from agent.models.alerts import ProactiveAlert

logger = logging.getLogger(__name__)


class ProactiveScheduler:
    def __init__(self, scanner: ProactiveScanner = proactive_scanner, repo: AlertsRepository = alerts_repo):
        self.scanner = scanner
        self.repo = repo
        self.scheduler = BackgroundScheduler()
        self._is_running = False

    def run_sweep(self, user_id: str = "default_user") -> List[ProactiveAlert]:
        """
        Executes an immediate proactive scan (schedule, preferences, deadlines, and
        new incoming email intents) for one user and persists detected alerts under their user_id.
        """
        detected_alerts = self.scanner.scan_all(user_id=user_id)
        saved_alerts: List[ProactiveAlert] = []
        for alert in detected_alerts:
            self.repo.create_alert(alert, user_id=user_id)
            event_broadcaster.broadcast_threadsafe(
                "proactive_alert",
                alert.model_dump(mode="json"),
                user_id=user_id,
            )
            saved_alerts.append(alert)
        return saved_alerts

    def run_sweep_all_users(self) -> int:
        """Sweeps every user with stored Google OAuth tokens so incoming mail is watched automatically."""
        try:
            users = self.scanner.oauth_repo.list_connected_users(provider="google")
        except Exception as exc:
            logger.warning("ProactiveScheduler could not list connected users: %s", exc)
            return 0

        total_saved = 0
        for uid in users:
            try:
                saved = self.run_sweep(user_id=uid)
                total_saved += len(saved)
            except Exception as exc:
                logger.warning("ProactiveScheduler sweep failed for user=%s: %s", uid, exc)
        return total_saved

    def start(self, interval_seconds: int = 120) -> None:
        """Starts periodic background monitoring across all connected accounts."""
        if not self._is_running:
            safe_interval = max(30, int(interval_seconds))
            self.scheduler.add_job(
                self.run_sweep_all_users,
                "interval",
                seconds=safe_interval,
                id="proactive_sweep_job",
                replace_existing=True,
                max_instances=1,
                coalesce=True,
            )
            self.scheduler.start()
            self._is_running = True
            logger.info("ProactiveScheduler started (interval=%ss)", safe_interval)

    def stop(self) -> None:
        """Gracefully halts the background scheduler."""
        if self._is_running:
            self.scheduler.shutdown(wait=False)
            self._is_running = False


proactive_scheduler = ProactiveScheduler()

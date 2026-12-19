import tempfile
from pathlib import Path
import pytest

from agent.db.alerts_repo import AlertsRepository
from agent.db.connection import DatabaseManager
from agent.db.schema import init_database
from agent.models.alerts import ProactiveAlertType
from agent.proactive.email_intelligence import EmailIntelligenceService
from agent.proactive.scanner import ProactiveScanner
from agent.proactive.scheduler import ProactiveScheduler


@pytest.fixture
def isolated_intel_db():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = Path(tmpdir) / "test_intel.db"
        manager = DatabaseManager(db_path=db_path)
        init_database(manager, sync_live=False)
        yield manager


def test_email_intelligence_detects_meeting_request_and_builds_alert(isolated_intel_db):
    intel = EmailIntelligenceService(manager=isolated_intel_db)
    extraction = intel.analyze_email(
        user_id="user_a",
        email_id="msg_mtg_01",
        sender="recruiter@acme.com",
        subject="Interview Sync Request",
        body="Hi, can we schedule a 30-minute technical interview call tomorrow at 2:30 PM?",
        use_llm=False,
    )
    assert extraction.is_actionable is True
    assert extraction.action_kind == "MEETING_REQUEST"
    assert extraction.proposed_start is not None
    assert "14:30:00" in extraction.proposed_start
    assert "recruiter@acme.com" in extraction.attendees

    alert = intel.build_alert(
        user_id="user_a",
        email_id="msg_mtg_01",
        sender="recruiter@acme.com",
        subject="Interview Sync Request",
        extraction=extraction,
    )
    assert alert is not None
    assert alert.alert_type == ProactiveAlertType.EMAIL_MEETING_REQUEST
    assert alert.proposed_action is not None
    assert alert.proposed_action["tool_name"] == "create_calendar_event"


def test_email_intelligence_detects_deadline_and_ignores_newsletters(isolated_intel_db):
    intel = EmailIntelligenceService(manager=isolated_intel_db)

    deadline_ext = intel.analyze_email(
        user_id="user_a",
        email_id="msg_due_01",
        sender="ops@company.org",
        subject="Action Required: Submit Q4 Budget",
        body="Reminder: your Q4 budget sheet is due by 2026-12-22 5:00 PM.",
        use_llm=False,
    )
    assert deadline_ext.action_kind == "DEADLINE_TASK"
    deadline_alert = intel.build_alert(
        user_id="user_a",
        email_id="msg_due_01",
        sender="ops@company.org",
        subject="Action Required: Submit Q4 Budget",
        extraction=deadline_ext,
    )
    assert deadline_alert is not None
    assert deadline_alert.alert_type == ProactiveAlertType.EMAIL_ACTION_ITEM
    assert deadline_alert.proposed_action["tool_name"] == "create_task"

    news_ext = intel.analyze_email(
        user_id="user_a",
        email_id="msg_news_01",
        sender="digest-newsletter@marketing.example",
        subject="Weekly Tech Digest",
        body="Here are the top 10 stories this week. Unsubscribe anytime.",
        use_llm=False,
    )
    assert news_ext.is_actionable is False
    assert (
        intel.build_alert(
            user_id="user_a",
            email_id="msg_news_01",
            sender="digest-newsletter@marketing.example",
            subject="Weekly Tech Digest",
            extraction=news_ext,
        )
        is None
    )


def test_email_intelligence_deduplicates_and_scopes_alerts_by_user(isolated_intel_db):
    with isolated_intel_db.get_connection() as conn:
        conn.execute(
            """
            INSERT INTO mock_emails (email_id, sender, recipient, subject, body, priority, is_read, status)
            VALUES ('msg_dedup_1', 'lead@partner.io', 'me@example.com', 'Project Demo Call',
                    'Please join our demo meeting tomorrow at 11:00 AM.', 'HIGH', 0, 'INBOX');
            """
        )

    scanner = ProactiveScanner(manager=isolated_intel_db)
    repo = AlertsRepository(manager=isolated_intel_db)
    sched = ProactiveScheduler(scanner=scanner, repo=repo)

    # First sweep processes the unread email and persists under user_alpha
    first_alerts = sched.run_sweep(user_id="user_alpha")
    assert any(a.alert_id == "alert_email_mtg_msg_dedup_1" for a in first_alerts)
    assert len(repo.list_unresolved(user_id="user_alpha")) >= 1
    assert len(repo.list_unresolved(user_id="user_beta")) == 0

    # Second sweep for same user must NOT re-process the email into a new alert
    second_pass = scanner.scan_incoming_email_intents(user_id="user_alpha")
    assert second_pass == []


def test_three_stage_triage_funnel_filters_spam_and_irrelevant_before_tier_b(isolated_intel_db):
    intel = EmailIntelligenceService(manager=isolated_intel_db)

    # Stage 1 drop: promotional newsletter / unsubscribe spam
    t1, e1 = intel.analyze_email_with_triage(
        user_id="user_a",
        email_id="tri_spam_1",
        sender="deals-noreply@shop.example",
        subject="50% Off Flash Sale Ends Tonight!",
        body="Shop now and use promo code SAVE50. Unsubscribe anytime.",
        use_llm=False,
    )
    assert t1.stage_reached == "STAGE_1_SPAM"
    assert t1.should_escalate_to_tier_b is False
    assert e1.is_actionable is False

    # Stage 1 drop: OTP / verification code
    t_otp, _ = intel.analyze_email_with_triage(
        user_id="user_a",
        email_id="tri_otp_1",
        sender="security@service.example",
        subject="Your verification code",
        body="Use OTP 482910 to complete login. This security code expires in 5 minutes.",
        use_llm=False,
    )
    assert t_otp.stage_reached == "STAGE_1_SPAM"
    assert t_otp.spam.category == "OTP_AUTH"

    # Stage 2 drop: legitimate HAM email but irrelevant to PACT scheduling/tasks (receipt/shipping)
    t2, e2 = intel.analyze_email_with_triage(
        user_id="user_a",
        email_id="tri_receipt_1",
        sender="orders@amazon.example",
        subject="Your order shipped - tracking number 1Z999",
        body="Thank you for your purchase. Delivery tracking receipt attached.",
        use_llm=False,
    )
    assert t2.stage_reached == "STAGE_2_ENCODER"
    assert t2.should_escalate_to_tier_b is False
    assert t2.relevancy is not None and t2.relevancy.is_relevant is False
    assert e2.is_actionable is False

    # Stage 3 pass: real official interview scheduling request passes both gates
    t3, e3 = intel.analyze_email_with_triage(
        user_id="user_a",
        email_id="tri_interview_1",
        sender="hr@stripe.example",
        subject="Technical Interview Schedule Confirmation",
        body="Hi, let's schedule a Google Meet interview call tomorrow at 3:00 PM.",
        use_llm=False,
    )
    assert t3.stage_reached == "STAGE_3_COMPLEX_LLM"
    assert t3.should_escalate_to_tier_b is True
    assert t3.relevancy is not None and t3.relevancy.is_relevant is True
    assert e3.action_kind == "MEETING_REQUEST"

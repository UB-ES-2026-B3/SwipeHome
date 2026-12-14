"""E2E de candidaturas, filtros y propuestas simultáneas en dos viviendas."""
from datetime import timedelta
from unittest.mock import patch

from accounts import repository
from properties.test_discovery import STAMP
from qa.fixtures import BrowserFixture


class WorkflowBrowserTests(BrowserFixture):
    def test_presentation_and_explorer(self):
        self.seed("second", "other_seller", title="Otra casa", created_at=STAMP + timedelta(seconds=1))
        self.browser("workflows", "presentation")

    def test_interest_confirmation_and_rejection(self):
        accepted, _ = self.publish(title="Piso para confirmar")
        rejected, _ = self.publish(title="Piso para rechazar")
        self.browser("workflows", "matches")
        accepted_key = repository.decision_key(self.uids["buyer"], accepted)
        rejected_key = repository.decision_key(self.uids["other"], rejected)
        self.assertEqual(self.rows("matches")[accepted_key]["status"], "CONFIRMED")
        self.assertEqual(self.rows("matches")[rejected_key]["status"], "REJECTED")
        self.assertEqual(set(self.rows("matches")), {accepted_key, rejected_key})
        self.assertEqual(len(self.rows("notifications")), 2)

    def test_preferences_profile_explorer_and_private_reset(self):
        self.seed("affordable", "seller", title="Piso asequible", price_cents=45000)
        self.seed("discarded", "seller", title="Piso descartado", created_at=STAMP + timedelta(seconds=1))
        self.browser("workflows", "preferences")
        key = repository.decision_key(self.uids["buyer"], "discarded")
        self.assertEqual({key: "PASS"}, {doc: row["value"] for doc, row in self.rows("swipes").items()})
        self.assertTrue(all(value is None for value in repository.get_search_preferences(self.uids["buyer"]).values()))
        self.assertTrue(all(value is None for value in repository.get_search_preferences(self.uids["other"]).values()))

    def test_alert_preferences_publication_notification_and_exploration(self):
        compatible_title = "Piso compatible con avisos"
        incompatible_title = "Piso incompatible con avisos"
        disabled_title = "Piso publicado con avisos desactivados"
        self.browser("workflows", "alerts-setup")
        self.assertEqual(repository.get_search_preferences(self.uids["buyer"])["max_price"], "1000.00")
        self.assertTrue(repository.get_exploration_alerts(self.uids["buyer"])["enabled"])

        with patch("accounts.repository._schedule_publication_event_processing"):
            compatible_id, _ = self.publish(title=compatible_title, price="950.50")
            incompatible_id, _ = self.publish(title=incompatible_title, price="1500.00")
        for listing_id in (compatible_id, incompatible_id):
            event_id = f"publication_event_{listing_id}"
            self.assertEqual(repository.process_publication_events(limit=1, event_id=event_id), 1)
            self.assertTrue(self.collections["publication_events"].document(event_id).get().to_dict()["processed"])

        notices = [
            row for row in self.rows("notifications").values()
            if row.get("recipient_uid") == self.uids["buyer"] and row.get("type") == "PROPERTY_MATCH"
        ]
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]["listing_id"], compatible_id)
        compatible_result = self.collections["publication_events"].document(
            f"publication_event_{compatible_id}"
        ).collection("results").document(self.uids["buyer"]).get().to_dict()
        incompatible_result = self.collections["publication_events"].document(
            f"publication_event_{incompatible_id}"
        ).collection("results").document(self.uids["buyer"]).get().to_dict()
        self.assertEqual(compatible_result["outcome"], "NOTIFIED")
        self.assertEqual(incompatible_result["outcome"], "SKIPPED")
        self.assertEqual(incompatible_result["reason"], "PREFERENCES_MISMATCH")
        self.browser("workflows", "alerts-open")

        with patch("accounts.repository._schedule_publication_event_processing"):
            disabled_id, _ = self.publish(title=disabled_title, price="950.50")
        disabled_event_id = f"publication_event_{disabled_id}"
        self.assertEqual(repository.process_publication_events(limit=1, event_id=disabled_event_id), 1)
        self.assertTrue(
            self.collections["publication_events"].document(disabled_event_id).get().to_dict()["processed"]
        )
        self.assertEqual(len(self.rows("notifications")), 1)
        self.assertFalse(repository.get_exploration_alerts(self.uids["buyer"])["enabled"])
        self.assertTrue(all(value is None for value in repository.get_search_preferences(self.uids["buyer"]).values()))
        self.assertFalse(repository.get_exploration_alerts(self.uids["other"])["enabled"])
        self.assertTrue(all(value is None for value in repository.get_search_preferences(self.uids["other"]).values()))
        self.assertNotIn(
            repository.decision_key(self.uids["buyer"], compatible_id),
            self.rows("swipes"),
        )

    def test_two_homes_keep_independent_proposal_status(self):
        self.seed("second", "seller", title="Piso todavía disponible")
        self.candidate("buyer")
        self.candidate("other")
        self.candidate("other", identifier="second")
        matches = self.rows("matches")
        self.browser("workflows", "independent-proposals")
        proposals = {record["listing_id"]: record for record in self.rows("proposals").values()}
        self.assertEqual(proposals["home"]["status"], "ACCEPTED")
        self.assertEqual(proposals["second"]["status"], "REJECTED")
        homes = self.rows("listings")
        self.assertEqual(repository.listing_availability(homes["home"]), "CLOSED")
        self.assertEqual(repository.listing_availability(homes["second"]), "ACTIVE")
        self.assertIsNone(self.rows("selections")["second"].get("pending_proposal_id"))
        self.assertEqual(matches, self.rows("matches"))

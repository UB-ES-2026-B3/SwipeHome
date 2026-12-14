from datetime import datetime, timezone
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import time
from types import SimpleNamespace
from unittest import skipUnless
from unittest.mock import MagicMock, patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase

from accounts import repository
from accounts.notification_service import list_notifications
from properties.preferences import validate_preferences
from properties import test_firestore as base


class ExplorationAlertsApiTests(SimpleTestCase):
    def setUp(self):
        self.enterContext(patch("accounts.authentication.get_app"))
        self.verify = self.enterContext(patch(
            "accounts.authentication.auth.verify_id_token",
            return_value={"uid": "buyer-1", "auth_time": 100},
        ))
        self.enterContext(patch("accounts.repository.is_session_revoked", return_value=False))
        self.profile = self.enterContext(patch(
            "accounts.repository.get_user_profile",
            return_value={"role": "BUYER", "name": "Buyer"},
        ))
        self.get_alerts = self.enterContext(patch(
            "properties.alert_views.repository.get_exploration_alerts",
            return_value={"enabled": False, "activated_at": None},
        ))
        self.set_alerts = self.enterContext(patch(
            "properties.alert_views.repository.set_exploration_alerts",
            return_value={"enabled": True, "activated_at": "2026-12-07T10:00:00Z"},
        ))

    def headers(self):
        return {"HTTP_AUTHORIZATION": "Bearer valid-token"}

    def test_requires_authentication_and_buyer_role(self):
        self.assertEqual(self.client.get("/api/exploracion/alertas").status_code, 401)
        self.assertEqual(self.client.put("/api/exploracion/alertas").status_code, 401)
        self.profile.return_value = {"role": "SELLER", "name": "Seller"}
        self.assertEqual(self.client.get("/api/exploracion/alertas", **self.headers()).status_code, 403)
        self.assertEqual(
            self.client.put(
                "/api/exploracion/alertas",
                data='{"enabled": true}',
                content_type="application/json",
                **self.headers(),
            ).status_code,
            403,
        )
        self.get_alerts.assert_not_called()
        self.set_alerts.assert_not_called()

    def test_get_returns_default_disabled_with_no_store(self):
        response = self.client.get("/api/exploracion/alertas", **self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"enabled": False, "activated_at": None})
        self.assertIn("no-store", response["Cache-Control"])
        self.get_alerts.assert_called_once_with("buyer-1")

    def test_put_rejects_non_boolean_extra_fields_and_invalid_json(self):
        for payload in (
            '{"enabled": "true"}',
            '{"enabled": 1}',
            '{"enabled": null}',
            '{}',
            '{"enabled": true, "extra": 1}',
            '[]',
            '{bad',
        ):
            with self.subTest(payload=payload):
                response = self.client.put(
                    "/api/exploracion/alertas",
                    data=payload,
                    content_type="application/json",
                    **self.headers(),
                )
                self.assertEqual(response.status_code, 400)
        self.assertEqual(
            self.client.put(
                "/api/exploracion/alertas",
                data="enabled=true",
                content_type="text/plain",
                **self.headers(),
            ).status_code,
            400,
        )
        self.set_alerts.assert_not_called()

    def test_put_valid_boolean_updates_authenticated_user(self):
        response = self.client.put(
            "/api/exploracion/alertas",
            data='{"enabled": true}',
            content_type="application/json",
            **self.headers(),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["enabled"], True)
        self.assertIn("no-store", response["Cache-Control"])
        self.set_alerts.assert_called_once_with("buyer-1", True)


class ExplorerListingDetailApiTests(SimpleTestCase):
    def setUp(self):
        self.enterContext(patch("accounts.authentication.get_app"))
        self.enterContext(patch(
            "accounts.authentication.auth.verify_id_token",
            return_value={"uid": "buyer-1", "auth_time": 100},
        ))
        self.enterContext(patch("accounts.repository.is_session_revoked", return_value=False))
        self.profile = self.enterContext(patch(
            "accounts.repository.get_user_profile",
            return_value={"role": "BUYER", "name": "Buyer"},
        ))
        self.get_listing = self.enterContext(patch(
            "properties.alert_views.repository.get_explorer_listing",
            return_value={
                "id": "prop-1",
                "title": "Piso luminoso",
                "street": "Calle Mayor 1",
                "city": "Barcelona",
                "postal_code": "08001",
                "description": "Amplio",
                "price": "950.00",
                "surface": "65.00",
                "bedrooms": 2,
                "bathrooms": 1,
                "people": 2,
                "shared_accommodation": False,
                "photos": ["https://example.com/1.jpg", "https://example.com/2.jpg"],
                "created_at": "2026-12-07T10:00:00Z",
            },
        ))

    def headers(self):
        return {"HTTP_AUTHORIZATION": "Bearer valid-token"}

    def test_requires_buyer_auth(self):
        self.assertEqual(self.client.get("/api/inmuebles/prop-1/exploracion").status_code, 401)
        self.profile.return_value = {"role": "SELLER", "name": "Seller"}
        self.assertEqual(self.client.get("/api/inmuebles/prop-1/exploracion", **self.headers()).status_code, 403)
        self.get_listing.assert_not_called()

    def test_returns_full_listing_when_eligible(self):
        response = self.client.get("/api/inmuebles/prop-1/exploracion", **self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(response.json()["id"], "prop-1")
        self.assertEqual(len(response.json()["photos"]), 2)
        self.get_listing.assert_called_once_with("buyer-1", "prop-1")

    def test_returns_404_contract_when_ineligible_or_invalid_id(self):
        self.get_listing.return_value = None
        response = self.client.get("/api/inmuebles/prop-1/exploracion", **self.headers())
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {
            "error": {
                "code": "PROPERTY_NOT_AVAILABLE_IN_EXPLORER",
                "message": "Esta vivienda ya no está disponible en tu explorador.",
            }
        })
        bad_id = self.client.get("/api/inmuebles/__bad__/exploracion", **self.headers())
        self.assertEqual(bad_id.status_code, 404)
        self.assertEqual(bad_id.json()["error"]["code"], "PROPERTY_NOT_AVAILABLE_IN_EXPLORER")


class PublicationEventsAndNotificationsTests(SimpleTestCase):
    def test_notification_service_formats_property_match_with_data_inmueble_id(self):
        stamp = datetime(2026, 12, 6, 15, 30, tzinfo=timezone.utc)
        user = SimpleNamespace(uid="buyer-1", role="BUYER")
        row = {
            "id": "property-match-abc",
            "type": "PROPERTY_MATCH",
            "message": "Se ha publicado una vivienda que coincide con tus preferencias: Piso en Barcelona.",
            "created_at": stamp,
            "listing_id": "inmueble_77",
            "listing_title": "Piso en Barcelona",
        }
        with patch("accounts.notification_service.repository.get_notifications", return_value=[row]):
            page = list_notifications(user, {})
        self.assertEqual(len(page["items"]), 1)
        item = page["items"][0]
        self.assertEqual(item["type"], "PROPERTY_MATCH")
        self.assertEqual(item["data"], {"inmueble_id": "inmueble_77"})
        self.assertEqual(item["listing"], {"id": "inmueble_77", "title": "Piso en Barcelona"})

    def test_process_publication_events_command_delegates_and_validates(self):
        with patch("accounts.repository.process_publication_events", return_value=2) as proc:
            call_command("process_publication_events", "--limit", "10", "--batch-size", "25")
        proc.assert_called_once_with(limit=10, batch_size=25)
        with self.assertRaises(CommandError):
            call_command("process_publication_events", "--limit", "0")
        with self.assertRaises(CommandError):
            call_command("process_publication_events", "--batch-size", "0")

    def test_deliver_property_match_notice_checks_activation_time_swipes_and_filters(self):
        published_at = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)
        before_pub = datetime(2026, 12, 7, 11, 0, tzinfo=timezone.utc)
        after_pub = datetime(2026, 12, 7, 13, 0, tzinfo=timezone.utc)
        listing_data = {
            "title": "Piso centro",
            "street": "Calle 1",
            "city": "Barcelona",
            "postal_code": "08001",
            "description": "Bonito",
            "seller_uid": "seller-1",
            "price_cents": 90000,
            "surface_hundredths": 6000,
            "bedrooms": 2,
            "bathrooms": 1,
            "people": 2,
            "shared_accommodation": False,
            "photos": ["https://example.com/1.jpg"],
            "published": True,
            "availability": "ACTIVE",
            "created_at": published_at,
        }

        def make_snap(exists, data=None):
            snap = MagicMock(exists=exists)
            snap.to_dict.return_value = data
            return snap

        def run_case(alert_data, user_data, *, swipe_exists=False, pref_data=None):
            client = MagicMock()
            event_ref = MagicMock()
            result_ref = event_ref.collection.return_value.document.return_value
            snaps = {
                result_ref: make_snap(False),
                "notif": make_snap(False),
                "listing": make_snap(True, listing_data),
                "alert": make_snap(True, alert_data),
                "user": make_snap(True, user_data),
                "swipe": make_snap(swipe_exists, {} if swipe_exists else None),
                "pref": make_snap(pref_data is not None, pref_data),
            }

            def col_side_effect(name):
                col = MagicMock()
                if name == repository.NOTIFICATIONS_COLLECTION:
                    col.document.return_value.get.side_effect = lambda transaction=None: snaps["notif"]
                elif name == repository.LISTINGS_COLLECTION:
                    col.document.return_value.get.side_effect = lambda transaction=None: snaps["listing"]
                elif name == repository.EXPLORATION_ALERTS_COLLECTION:
                    col.document.return_value.get.side_effect = lambda transaction=None: snaps["alert"]
                elif name == repository.USERS_COLLECTION:
                    col.document.return_value.get.side_effect = lambda transaction=None: snaps["user"]
                elif name == repository.SWIPES_COLLECTION:
                    col.document.return_value.get.side_effect = lambda transaction=None: snaps["swipe"]
                elif name == repository.PREFERENCES_COLLECTION:
                    col.document.return_value.get.side_effect = lambda transaction=None: snaps["pref"]
                return col

            client.collection.side_effect = col_side_effect
            result_ref.get.side_effect = lambda transaction=None: snaps[result_ref]
            tx = MagicMock()
            with patch("accounts.repository._run_selection_transaction", side_effect=lambda c, fn: fn(tx)):
                delivered = repository._deliver_property_match_notice(
                    client, "buyer-1", "inm-1", event_ref, "publication_event_inm-1", published_at,
                )
            return delivered, tx, result_ref

        # Activación posterior a la publicación -> descarta y persiste resultado SKIPPED.
        delivered, tx, result_ref = run_case({"enabled": True, "activated_at": after_pub}, {"role": "BUYER"})
        self.assertFalse(delivered)
        tx.create.assert_called_once()
        self.assertIs(tx.create.call_args.args[0], result_ref)
        self.assertEqual(tx.create.call_args.args[1]["outcome"], "SKIPPED")

        # Activación anterior, pero sin rol BUYER -> descarta y persiste resultado SKIPPED.
        delivered, tx, result_ref = run_case({"enabled": True, "activated_at": before_pub}, {"role": "SELLER"})
        self.assertFalse(delivered)
        tx.create.assert_called_once()
        self.assertIs(tx.create.call_args.args[0], result_ref)
        self.assertEqual(tx.create.call_args.args[1]["outcome"], "SKIPPED")

    def test_set_exploration_alerts_returns_persisted_server_activation_time(self):
        client = MagicMock()
        ref = client.collection.return_value.document.return_value
        before = MagicMock(exists=False)
        before.to_dict.return_value = {}
        ref.get.return_value = before
        tx = MagicMock()

        with patch("accounts.repository._selection_client", return_value=client), patch(
            "accounts.repository._run_selection_transaction", side_effect=lambda c, fn: fn(tx)
        ), patch(
            "accounts.repository.get_exploration_alerts",
            return_value={"enabled": True, "activated_at": "2026-12-08T09:30:00Z"},
        ) as read_committed:
            res = repository.set_exploration_alerts("buyer-1", True)

        self.assertEqual(res, {"enabled": True, "activated_at": "2026-12-08T09:30:00Z"})
        ref.get.assert_called_once_with(transaction=tx)
        read_committed.assert_called_once_with("buyer-1")

    def test_schedule_publication_event_processing_runs_async_without_blocking(self):
        with patch("accounts.repository.process_publication_events") as proc:
            repository._schedule_publication_event_processing("publication_event_1")
            # Esperar brevemente al hilo daemon para verificar que delegó.
            for _ in range(50):
                if proc.called:
                    break
                import time
                time.sleep(0.01)
        proc.assert_called_once_with(limit=1, event_id="publication_event_1")


@skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST"), "Requiere Firestore Emulator local.")
class FirestoreAlertsTests(SimpleTestCase):
    collection = base.FirestoreDecisionTests.collection
    seed = base.FirestoreDecisionTests.seed
    post = base.FirestoreDecisionTests.post
    rows = base.FirestoreDecisionTests.rows
    counts = base.FirestoreDecisionTests.counts

    def setUp(self):
        base.FirestoreDecisionTests.setUp(self)
        self.collections["USERS_COLLECTION"] = self.prefix + "_users"
        self.collections["PREFERENCES_COLLECTION"] = self.prefix + "_preferences"
        self.collections["EXPLORATION_ALERTS_COLLECTION"] = self.prefix + "_exploration_alerts"
        self.collections["PUBLICATION_EVENTS_COLLECTION"] = self.prefix + "_publication_events"
        self.enterContext(patch.object(repository, "USERS_COLLECTION", self.collections["USERS_COLLECTION"]))
        self.enterContext(patch.object(repository, "PREFERENCES_COLLECTION", self.collections["PREFERENCES_COLLECTION"]))
        self.enterContext(patch.object(
            repository, "EXPLORATION_ALERTS_COLLECTION", self.collections["EXPLORATION_ALERTS_COLLECTION"]
        ))
        self.enterContext(patch.object(
            repository, "PUBLICATION_EVENTS_COLLECTION", self.collections["PUBLICATION_EVENTS_COLLECTION"]
        ))
        self.addCleanup(self.clean)

    def clean(self):
        events_col = self.db.collection(self.collections["PUBLICATION_EVENTS_COLLECTION"])
        for event_snap in events_col.stream():
            for res_snap in event_snap.reference.collection("results").stream():
                res_snap.reference.delete()
            event_snap.reference.delete()
        for name in self.collections.values():
            for snap in self.db.collection(name).stream():
                snap.reference.delete()

    def add_buyer(self, uid, preferences=None):
        self.collection("users").document(uid).set({"name": uid, "role": "BUYER"})
        repository.set_exploration_alerts(uid, True)
        if preferences is not None:
            values, errors = validate_preferences(preferences)
            self.assertEqual(errors, {})
            repository.save_search_preferences(uid, values)

    def create_event(self, listing_id, event_id, published_at):
        ref = self.collection("publication_events").document(event_id)
        ref.set({
            "event_id": event_id,
            "type": "PROPERTY_PUBLISHED",
            "inmueble_id": listing_id,
            "published_at": published_at,
            "processed": False,
            "attempts": 0,
            "last_cursor_uid": None,
        })
        return ref

    def create_listing(self, seller_uid="seller-1"):
        container = MagicMock()
        container.get_blob_client.return_value = MagicMock(url="https://example.com/photo.jpg")
        values = {
            "title": "Ático luminoso",
            "street": "Calle Mayor 10",
            "city": "Barcelona",
            "postal_code": "08001",
            "description": "Muy soleado",
            "price": 1200,
            "surface": 75,
            "bedrooms": 2,
            "bathrooms": 1,
            "people": 2,
            "shared_accommodation": False,
        }
        with patch("accounts.repository.get_container_client", return_value=container), patch(
            "accounts.repository._schedule_publication_event_processing"
        ):
            created = repository.create_listing(
                seller_uid,
                values=values,
                photos=[SimpleUploadedFile("a.jpg", b"img", content_type="image/jpeg")],
            )
        return created["id"], f"publication_event_{created['id']}"

    def test_alert_preferences_transition_is_private_and_persistent(self):
        endpoint = "/api/exploracion/alertas"
        headers = {"HTTP_AUTHORIZATION": "Bearer buyer-alerts"}
        other_headers = {"HTTP_AUTHORIZATION": "Bearer buyer-other"}

        initial = self.client.get(endpoint, **headers)
        self.assertEqual(initial.status_code, 200)
        self.assertEqual(initial.json(), {"enabled": False, "activated_at": None})

        enabled = self.client.put(
            endpoint, '{"enabled": true}', content_type="application/json", **headers,
        )
        self.assertEqual(enabled.status_code, 200)
        first_activation = enabled.json()["activated_at"]
        self.assertTrue(first_activation)

        repeated = self.client.put(
            endpoint, '{"enabled": true}', content_type="application/json", **headers,
        )
        self.assertEqual(repeated.json()["activated_at"], first_activation)
        self.assertEqual(self.client.get(endpoint, **other_headers).json(), {
            "enabled": False, "activated_at": None,
        })

        disabled = self.client.put(
            endpoint, '{"enabled": false}', content_type="application/json", **headers,
        )
        self.assertEqual(disabled.status_code, 200)
        self.assertEqual(disabled.json(), {"enabled": False, "activated_at": None})

        time.sleep(0.02)
        reenabled = self.client.put(
            endpoint, '{"enabled": true}', content_type="application/json", **headers,
        )
        self.assertEqual(reenabled.status_code, 200)
        self.assertNotEqual(reenabled.json()["activated_at"], first_activation)
        self.assertEqual(self.client.get(endpoint, **headers).json(), reenabled.json())

    def test_end_to_end_publication_event_notifies_eligible_buyer_and_skips_retroactive(self):
        self.collection("users").document("seller-1").set({"name": "Seller", "email": "s@example.com", "role": "SELLER"})
        self.collection("users").document("buyer-eligible").set({"name": "Buyer 1", "email": "b1@example.com", "role": "BUYER"})
        self.collection("users").document("buyer-late").set({"name": "Buyer 2", "email": "b2@example.com", "role": "BUYER"})
        self.collection("users").document("buyer-mismatch").set({"name": "Buyer 3", "email": "b3@example.com", "role": "BUYER"})

        # buyer-eligible y buyer-mismatch activan antes de publicar; buyer-mismatch filtra > 2000 EUR.
        res_eligible = repository.set_exploration_alerts("buyer-eligible", True)
        self.assertTrue(res_eligible["enabled"])
        self.assertIsNotNone(res_eligible["activated_at"])
        repository.set_exploration_alerts("buyer-mismatch", True)
        repository.save_search_preferences("buyer-mismatch", {"min_price": "2000.00"})

        container = MagicMock()
        blob = MagicMock(url="https://example.com/photo.jpg")
        container.get_blob_client.return_value = blob
        values = {
            "title": "Ático luminoso",
            "street": "Calle Mayor 10",
            "city": "Barcelona",
            "postal_code": "08001",
            "description": "Muy soleado",
            "price": 1200,
            "surface": 75,
            "bedrooms": 2,
            "bathrooms": 1,
            "people": 2,
            "shared_accommodation": False,
        }
        with patch("accounts.repository.get_container_client", return_value=container), patch(
            "accounts.repository._schedule_publication_event_processing"
        ) as sched:
            created = repository.create_listing(
                "seller-1",
                values=values,
                photos=[SimpleUploadedFile("a.jpg", b"img", content_type="image/jpeg")],
            )
        listing_id = created["id"]
        event_id = f"publication_event_{listing_id}"
        sched.assert_called_once_with(event_id)

        # buyer-late activa DESPUÉS de la publicación -> no debe recibir aviso retroactivo.
        repository.set_exploration_alerts("buyer-late", True)

        event_snap = self.collection("publication_events").document(event_id).get()
        listing_snap = self.collection("listings").document(listing_id).get()
        self.assertTrue(event_snap.exists)
        self.assertEqual(event_snap.to_dict()["published_at"], listing_snap.to_dict()["created_at"])

        processed = repository.process_publication_events(limit=10, event_id=event_id)
        self.assertEqual(processed, 1)

        # Solo buyer-eligible recibió PROPERTY_MATCH.
        notifs = self.rows("notifications")
        self.assertEqual(len(notifs), 1)
        notif_data = notifs[0].to_dict()
        self.assertEqual(notif_data["recipient_uid"], "buyer-eligible")
        self.assertEqual(notif_data["type"], "PROPERTY_MATCH")
        self.assertEqual(notif_data["listing_id"], listing_id)
        self.assertIn("preferences_version", notif_data)

        # buyer-mismatch quedó descartado de forma persistente: cambiar filtros y reintentar no reabre el descarte.
        repository.save_search_preferences("buyer-mismatch", {"min_price": "500.00"})
        event_snap.reference.update({"processed": False, "last_cursor_uid": None})
        repository.process_publication_events(limit=10, event_id=event_id)
        self.assertEqual(len(self.rows("notifications")), 1)

    def test_each_filter_and_filter_combinations_control_new_publication_notices(self):
        filter_cases = (
            ("city", "Barcelona", "Girona"),
            ("postal_code", "08001", "08002"),
            ("min_price", "900.00", "1000.00"),
            ("max_price", "1000.00", "900.00"),
            ("min_area", "60.00", "70.00"),
            ("max_area", "70.00", "60.00"),
            ("bedrooms", 2, 3),
            ("min_bathrooms", 1, 2),
            ("people_offered", 3, 2),
            ("is_shared", False, True),
        )
        expected = {"empty-filters", "combined-match"}
        for field, matching_value, mismatching_value in filter_cases:
            matching_uid = f"match-{field}"
            mismatching_uid = f"miss-{field}"
            self.add_buyer(matching_uid, {field: matching_value})
            self.add_buyer(mismatching_uid, {field: mismatching_value})
            expected.add(matching_uid)

        self.add_buyer("empty-filters")
        self.add_buyer("combined-match", {
            "city": " Barcelona ",
            "postal_code": "08001",
            "min_price": "900.00",
            "max_price": "1000.00",
            "min_area": "60.00",
            "max_area": "70.00",
            "bedrooms": 2,
            "min_bathrooms": 1,
            "people_offered": 3,
            "is_shared": False,
        })
        self.add_buyer("combined-mismatch", {"city": "Barcelona", "min_price": "1000.00"})
        self.seed("property-filters")
        event_id = "publication_event_property-filters"
        event_ref = self.create_event(
            "property-filters", event_id, datetime(2099, 1, 1, tzinfo=timezone.utc),
        )

        self.assertEqual(repository.process_publication_events(limit=1, event_id=event_id), 1)
        recipients = {row.to_dict()["recipient_uid"] for row in self.rows("notifications")}
        self.assertEqual(recipients, expected)
        self.assertEqual(
            event_ref.collection("results").document("miss-city").get().to_dict()["outcome"],
            "SKIPPED",
        )
        self.assertEqual(
            event_ref.collection("results").document("combined-mismatch").get().to_dict()["reason"],
            "PREFERENCES_MISMATCH",
        )

    def test_inactive_and_already_decided_properties_do_not_create_notices(self):
        self.add_buyer("buyer-rated")
        self.seed("property-rated")
        self.collection("swipes").document(
            repository.decision_key("buyer-rated", "property-rated")
        ).set({"decision": "PASS"})
        rated_event_id = "publication_event_property-rated"
        rated_event = self.create_event(
            "property-rated", rated_event_id, datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        self.assertEqual(repository.process_publication_events(limit=1, event_id=rated_event_id), 1)
        self.assertEqual(
            rated_event.collection("results").document("buyer-rated").get().to_dict()["reason"],
            "ALREADY_DECIDED",
        )

        self.seed("property-paused", availability="PAUSED")
        inactive_event_id = "publication_event_property-paused"
        inactive_event = self.create_event(
            "property-paused", inactive_event_id, datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        self.assertEqual(repository.process_publication_events(limit=1, event_id=inactive_event_id), 1)
        self.assertTrue(inactive_event.get().to_dict()["processed"])
        self.assertEqual(self.rows("notifications"), [])

    def test_updated_filters_apply_to_future_events_without_revisiting_completed_skip(self):
        self.add_buyer("buyer-filter-update", {"city": "Girona"})
        first_event_id = "publication_event_old-filter"
        first_event = self.create_event(
            "home", first_event_id, datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        self.assertEqual(repository.process_publication_events(limit=1, event_id=first_event_id), 1)
        self.assertEqual(
            first_event.collection("results").document("buyer-filter-update").get().to_dict()["outcome"],
            "SKIPPED",
        )

        preferences, errors = validate_preferences({"city": "Barcelona"})
        self.assertEqual(errors, {})
        repository.save_search_preferences("buyer-filter-update", preferences)
        self.seed("home-after-filter-update")
        second_event_id = "publication_event_new-filter"
        self.create_event(
            "home-after-filter-update", second_event_id, datetime(2099, 1, 2, tzinfo=timezone.utc),
        )
        self.assertEqual(repository.process_publication_events(limit=1, event_id=second_event_id), 1)
        self.assertEqual(
            {row.to_dict()["listing_id"] for row in self.rows("notifications")},
            {"home-after-filter-update"},
        )

        first_event.update({"processed": False, "last_cursor_uid": None})
        self.assertEqual(repository.process_publication_events(limit=1, event_id=first_event_id), 1)
        self.assertEqual(len(self.rows("notifications")), 1)

    def test_disabling_before_processing_prevents_notice_even_after_reactivation(self):
        self.collection("users").document("buyer-disable").set({"name": "Buyer", "role": "BUYER"})
        repository.set_exploration_alerts("buyer-disable", True)
        listing_id, event_id = self.create_listing()
        repository.set_exploration_alerts("buyer-disable", False)

        self.assertEqual(repository.process_publication_events(limit=1, event_id=event_id), 1)
        event_ref = self.collection("publication_events").document(event_id)
        self.assertTrue(event_ref.get().to_dict()["processed"])
        self.assertEqual(self.rows("notifications"), [])

        repository.set_exploration_alerts("buyer-disable", True)
        self.assertEqual(repository.process_publication_events(limit=1, event_id=event_id), 0)
        self.assertEqual(self.rows("notifications"), [])
        self.assertTrue(self.collection("listings").document(listing_id).get().exists)

    def test_processing_failure_is_resumable_without_partial_or_duplicate_notice(self):
        self.collection("users").document("buyer-retry").set({"name": "Buyer", "role": "BUYER"})
        repository.set_exploration_alerts("buyer-retry", True)
        listing_id, event_id = self.create_listing()
        event_ref = self.collection("publication_events").document(event_id)
        real_transaction = repository._run_selection_transaction
        failed = {"value": False}

        def fail_once(client, callback):
            if not failed["value"]:
                failed["value"] = True
                raise RuntimeError("injected transaction failure")
            return real_transaction(client, callback)

        with patch("accounts.repository._run_selection_transaction", side_effect=fail_once):
            self.assertEqual(repository.process_publication_events(limit=1, event_id=event_id), 0)

        self.assertFalse(event_ref.get().to_dict()["processed"])
        self.assertEqual(event_ref.get().to_dict()["attempts"], 1)
        self.assertFalse(event_ref.collection("results").document("buyer-retry").get().exists)
        self.assertEqual(self.rows("notifications"), [])

        self.assertEqual(repository.process_publication_events(limit=1, event_id=event_id), 1)
        self.assertEqual(repository.process_publication_events(limit=1, event_id=event_id), 0)
        self.assertTrue(event_ref.get().to_dict()["processed"])
        self.assertEqual(
            event_ref.collection("results").document("buyer-retry").get().to_dict()["outcome"],
            "NOTIFIED",
        )
        notices = self.rows("notifications")
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0].to_dict()["listing_id"], listing_id)

    def test_simultaneous_workers_create_one_notice_and_finish_event(self):
        self.add_buyer("buyer-concurrent")
        self.seed("property-concurrent")
        event_id = "publication_event_property-concurrent"
        event_ref = self.create_event(
            "property-concurrent", event_id, datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        barrier = Barrier(2)
        deliver = repository._deliver_property_match_notice

        def synchronize_delivery(*args, **kwargs):
            barrier.wait(timeout=10)
            return deliver(*args, **kwargs)

        with patch("accounts.repository._deliver_property_match_notice", side_effect=synchronize_delivery):
            with ThreadPoolExecutor(max_workers=2) as workers:
                results = list(workers.map(
                    lambda _: repository.process_publication_events(
                        limit=1, batch_size=10, event_id=event_id,
                    ),
                    range(2),
                ))

        self.assertEqual(sum(results), 1)
        self.assertTrue(event_ref.get().to_dict()["processed"])
        self.assertEqual(len(self.rows("notifications")), 1)
        result = event_ref.collection("results").document("buyer-concurrent").get()
        self.assertTrue(result.exists)
        self.assertEqual(result.to_dict()["outcome"], "NOTIFIED")

    def test_editing_and_reactivating_listing_does_not_create_publication_event(self):
        listing_id, event_id = self.create_listing()
        self.assertEqual(len(self.rows("publication_events")), 1)
        self.assertTrue(self.collection("publication_events").document(event_id).get().exists)

        repository.update_listing("seller-1", listing_id, {"title": "Título editado"}, expected_version=1)
        repository.pause_listing("seller-1", listing_id, expected_version=2)
        repository.reactivate_listing("seller-1", listing_id, expected_version=3)

        events = self.rows("publication_events")
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].id, event_id)
        self.assertEqual(events[0].to_dict()["type"], "PROPERTY_PUBLISHED")

    def test_concurrent_cursor_advance_does_not_regress_persisted_cursor(self):
        self.collection("users").document("seller-1").set({"name": "Seller", "email": "s@example.com", "role": "SELLER"})
        self.collection("users").document("buyer-a").set({"name": "A", "email": "a@example.com", "role": "BUYER"})
        self.collection("users").document("buyer-b").set({"name": "B", "email": "b@example.com", "role": "BUYER"})
        repository.set_exploration_alerts("buyer-a", True)
        repository.set_exploration_alerts("buyer-b", True)
        self.seed("prop-cur", seller_uid="seller-1", title="Piso cursor")
        event_id = "publication_event_prop-cur"
        event_ref = self.collection("publication_events").document(event_id)
        event_ref.set({
            "event_id": event_id,
            "type": "PROPERTY_PUBLISHED",
            "inmueble_id": "prop-cur",
            "published_at": datetime(2099, 1, 1, tzinfo=timezone.utc),
            "processed": False,
            "attempts": 0,
            "last_cursor_uid": None,
        })

        # Simular que otro worker ya avanzó el cursor a buyer-b justo antes del commit de advance.
        original_deliver = repository._deliver_property_match_notice
        bumped = {"done": False}

        def bump_cursor(*args, **kwargs):
            if not bumped["done"]:
                bumped["done"] = True
                event_ref.update({"last_cursor_uid": "buyer-b"})
            return original_deliver(*args, **kwargs)

        with patch("accounts.repository._deliver_property_match_notice", side_effect=bump_cursor):
            repository.process_publication_events(limit=1, batch_size=1, event_id=event_id, max_batches=1)

        # El cursor no retrocedió a buyer-a; conservó buyer-b.
        self.assertEqual(event_ref.get().to_dict()["last_cursor_uid"], "buyer-b")

    def test_explorer_listing_detail_returns_200_or_404_for_all_ineligibility_reasons(self):
        self.collection("users").document("seller-1").set({"name": "Seller", "email": "s@example.com", "role": "SELLER"})
        self.collection("users").document("buyer-1").set({"name": "Buyer", "email": "b@example.com", "role": "BUYER"})
        self.seed("prop-ok", seller_uid="seller-1", title="Piso OK")
        self.seed("prop-paused", seller_uid="seller-1", title="Piso pausado", availability="PAUSED")
        self.seed("prop-closed", seller_uid="seller-1", title="Piso cerrado", availability="CLOSED")
        self.seed("prop-decided", seller_uid="seller-1", title="Piso decidido")
        self.collection("swipes").document(repository.decision_key("buyer-1", "prop-decided")).set({"decision": "PASS"})
        repository.save_search_preferences("buyer-1", {"min_price": "500.00", "max_price": "1500.00"})
        self.seed("prop-filter", seller_uid="seller-1", title="Piso caro", price_cents=300000)

        seller = SimpleNamespace(uid="seller-1", display_name="Seller actual")
        with patch.object(repository.auth, "get_users", return_value=SimpleNamespace(users=[seller])):
            ok_resp = self.client.get("/api/inmuebles/prop-ok/exploracion", HTTP_AUTHORIZATION="Bearer buyer-1")
        self.assertEqual(ok_resp.json()["seller_name"], "Seller actual")
        self.assertEqual(ok_resp.status_code, 200)
        self.assertEqual(ok_resp.json()["id"], "prop-ok")

        for pid in ("prop-missing", "prop-paused", "prop-closed", "prop-decided", "prop-filter"):
            resp = self.client.get(f"/api/inmuebles/{pid}/exploracion", HTTP_AUTHORIZATION="Bearer buyer-1")
            self.assertEqual(resp.status_code, 404, pid)
            self.assertEqual(resp.json()["error"]["code"], "PROPERTY_NOT_AVAILABLE_IN_EXPLORER")

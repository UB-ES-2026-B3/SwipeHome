from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase

from accounts import repository
from accounts.notification_service import list_notifications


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
        listing = {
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

        client = MagicMock()
        alert_doc = MagicMock()
        alert_doc.exists = True
        alert_doc.to_dict.return_value = {"enabled": True, "activated_at": after_pub}
        client.collection.return_value.document.return_value.get.return_value = alert_doc
        # Activación posterior a la publicación -> no genera aviso.
        self.assertFalse(repository._deliver_property_match_notice(
            client, "buyer-1", "inm-1", listing, "publication_event_inm-1", published_at,
        ))

        # Activación anterior, pero sin rol BUYER -> no genera aviso.
        alert_doc.to_dict.return_value = {"enabled": True, "activated_at": before_pub}
        user_doc = MagicMock(exists=True)
        user_doc.to_dict.return_value = {"role": "SELLER"}
        client.collection.return_value.document.return_value.get.side_effect = [alert_doc, user_doc]
        self.assertFalse(repository._deliver_property_match_notice(
            client, "buyer-1", "inm-1", listing, "publication_event_inm-1", published_at,
        ))

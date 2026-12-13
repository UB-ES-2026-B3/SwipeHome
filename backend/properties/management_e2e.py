"""Recorrido US10 de gestión con SPA, Auth/Firestore Emulator y Azure Blob local."""
import base64

from accounts import repository
from properties.tests import jpeg
from qa.environment import blob_container
from qa.fixtures import BrowserFixture, scoped_collections


class ManagementBrowserTests(BrowserFixture):
    def setUp(self):
        super().setUp()
        self.collections.update(scoped_collections(self, self.db, ("photo_cleanup",)))

    def test_seller_edits_photos_and_coordinates_lifecycle_with_buyers(self):
        title = "Piso gestión US10.8 Girona"
        initial_photos = [jpeg(), jpeg()]
        listing_id, initial = self.publish(
            title=title,
            city="Girona",
            postal_code="17001",
            price="1200.00",
            photos=initial_photos,
        )
        added_photo = jpeg()
        preferences = {"city": "Girona", "max_price": "1500.00"}
        for user in ("buyer", "pending", "declined", "other"):
            repository.save_search_preferences(self.uids[user], preferences)
        self.candidate("other", "PASS", identifier=listing_id)

        self.browser(
            "management",
            "lifecycle",
            listingId=listing_id,
            listingTitle=title,
            addedPhoto=base64.b64encode(added_photo.read()).decode("ascii"),
        )

        repository.process_photo_cleanup(limit=100)
        stored = self.collections["listings"].document(listing_id).get().to_dict()
        self.assertEqual(stored["title"], "Piso reformado desde navegador")
        self.assertEqual(stored["street"], "Carrer de QA 12")
        self.assertEqual(stored["city"], "Girona")
        self.assertEqual(stored["postal_code"], "17001")
        self.assertEqual(stored["description"], "Edición persistida desde la interfaz real.")
        self.assertEqual(stored["price_cents"], 110000)
        self.assertEqual(stored["surface_hundredths"], 7000)
        self.assertEqual(stored["bedrooms"], 3)
        self.assertEqual(stored["bathrooms"], 2)
        self.assertEqual(stored["people"], 4)
        self.assertTrue(stored["shared_accommodation"])
        self.assertEqual(stored["availability"], "CLOSED")
        self.assertEqual(stored["closure_reason"], "WITHDRAWN")
        self.assertEqual(stored["version"], 5)
        self.assertEqual(len(stored["photos"]), 2)
        self.assertEqual(stored["photos"][1], initial["photos"][0])
        self.assertNotIn(initial["photos"][1], stored["photos"])

        container = blob_container()
        live_blobs = {
            blob.name for blob in container.list_blobs(name_starts_with=self.uids["seller"] + "/")
        }
        photo_names = {
            photo.removeprefix(container.url.rstrip("/") + "/") for photo in stored["photos"]
        }
        removed_name = initial["photos"][1].removeprefix(container.url.rstrip("/") + "/")

        proposals = list(self.collections["proposals"].stream())
        self.assertEqual(len(proposals), 1)
        self.assertEqual(proposals[0].to_dict()["status"], "REJECTED")
        matches = list(self.collections["matches"].stream())
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0].to_dict()["status"], "CONFIRMED")
        notices = [
            snapshot.to_dict() for snapshot in self.collections["notifications"].stream()
            if snapshot.to_dict().get("type") == "LISTING_CLOSED"
        ]
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]["recipient_uid"], self.uids["buyer"])

        swipes = self.rows("swipes")
        self.assertEqual(
            swipes[repository.decision_key(self.uids["other"], listing_id)]["value"],
            "PASS",
        )
        self.assertNotIn(repository.decision_key(self.uids["declined"], listing_id), swipes)
        cleanup_records = [
            snapshot.to_dict() for snapshot in self.collections["photo_cleanup"].stream()
            if snapshot.to_dict().get("photo_url") == initial["photos"][1]
        ]
        self.assertTrue(photo_names.issubset(live_blobs))
        self.assertEqual(len(cleanup_records), 1)
        self.assertTrue(cleanup_records[0]["processed"])
        self.assertEqual(cleanup_records[0].get("attempts", 0), 0)
        self.assertNotIn(
            removed_name,
            live_blobs,
            f"La fotografía retirada sigue en Azurite; limpieza={cleanup_records[0]}",
        )

"""Flujo de registro y autenticación en navegador con Auth/Firestore Emulator."""
from uuid import uuid4

from firebase_admin import auth

from accounts import repository
from qa.fixtures import BrowserFixture, PASSWORD


class AuthenticationBrowserTests(BrowserFixture):
    def remove_registered_user(self, email):
        app = repository.get_app()
        try:
            user = auth.get_user_by_email(email, app=app)
        except auth.UserNotFoundError:
            return
        self.db.collection(repository.USERS_COLLECTION).document(user.uid).delete()
        auth.delete_user(user.uid, app=app)

    def test_registration_login_session_and_role_routes(self):
        suffix = uuid4().hex
        buyer_email = f"qa-buyer-{suffix}@example.com"
        seller_email = f"qa-seller-{suffix}@example.com"
        self.addCleanup(self.remove_registered_user, buyer_email)
        self.addCleanup(self.remove_registered_user, seller_email)

        self.browser(
            "auth",
            "registration",
            buyerEmail=buyer_email,
            sellerEmail=seller_email,
            newPassword=PASSWORD,
        )

        self.remove_registered_user(buyer_email)
        self.remove_registered_user(seller_email)
        users = {snapshot.id for snapshot in self.db.collection(repository.USERS_COLLECTION).stream()}
        self.assertEqual(users, set(self.uids.values()))

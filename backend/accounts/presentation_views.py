"""HTTP de US12 sobre la identidad y el perfil existentes."""
import logging
from io import BytesIO

from azure.core.exceptions import ResourceNotFoundError
from django.core.exceptions import SuspiciousOperation
from django.http import HttpResponse, JsonResponse
from django.http.multipartparser import MultiPartParser, MultiPartParserError
from django.urls import reverse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_http_methods
from PIL import Image, ImageSequence

from . import repository
from .authentication import firebase_auth
from .profile_views import failure, update_profile_response
from .views import current_profile

logger = logging.getLogger(__name__)
PHOTO_LIMIT = 5 * 1024 * 1024
PHOTO_TYPES = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}


def photo_url(uid):
    return reverse("presentation-photo", kwargs={"uid": uid})


def presentation_fields(uid, data):
    return {"bio": data.get("bio", ""), "photo_url": photo_url(uid) if data.get("profile_photo") else None}


def private_profile(profile):
    data = repository.get_presentation_fields(profile["uid"]) or {}
    return {**profile, **presentation_fields(profile["uid"], data)}


@never_cache
@require_http_methods(["GET", "PATCH"])
def own_profile(request):
    if request.method == "PATCH":
        return update_profile_response(request, serialize=private_profile)
    return current_profile(request, serialize=private_profile)


def not_found():
    return JsonResponse({"error": "Perfil o fotografía no encontrado."}, status=404)


def invalid_photo():
    return JsonResponse({"error": {
        "code": "INVALID_PROFILE_PHOTO",
        "message": "La fotografía debe ser JPEG, PNG o WebP y no superar 5 MiB.",
    }}, status=400)


def parse_photo(request):
    if request.content_type != "multipart/form-data":
        raise ValueError()
    fields, files = MultiPartParser(request.META, request, request.upload_handlers).parse()
    try:
        photos = files.getlist("photo")
        if fields or set(files) != {"photo"} or len(photos) != 1 or photos[0].size > PHOTO_LIMIT:
            raise ValueError()
        photo = photos[0]
        content = photo.read(PHOTO_LIMIT + 1)
        if len(content) > PHOTO_LIMIT:
            raise ValueError()
        with Image.open(BytesIO(content)) as image:
            content_type = PHOTO_TYPES.get(image.format)
            if content_type is None or content_type != photo.content_type:
                raise ValueError()
            image.verify()
        with Image.open(BytesIO(content)) as image:
            for frame in ImageSequence.Iterator(image):
                frame.load()
        return content, content_type
    finally:
        for _, uploads in files.lists():
            for upload in uploads:
                upload.close()


@never_cache
@require_http_methods(["PUT", "DELETE"])
@firebase_auth
def own_photo(request):
    try:
        if request.method == "DELETE":
            repository.change_presentation_photo(request.user.uid)
            return HttpResponse(status=204)
        try:
            content, content_type = parse_photo(request)
        except (MultiPartParserError, SuspiciousOperation, ValueError, OSError,
                SyntaxError, Image.DecompressionBombError):
            return invalid_photo()
        repository.change_presentation_photo(request.user.uid, content=content, content_type=content_type)
        return JsonResponse({"photo_url": photo_url(request.user.uid)})
    except repository.ProfileNotFound:
        return not_found()
    except Exception as error:
        logger.error("Falló la actualización de la fotografía (%s).", type(error).__name__)
        return failure()


def read_presentation(request, uid, *, image=False):
    try:
        data = repository.get_authorized_presentation(request.user, uid)
        if data is None:
            return not_found()
        if image:
            photo = data.get("profile_photo")
            if not photo:
                return not_found()
            content = repository.read_presentation_photo(photo["key"])
            response = HttpResponse(content, content_type=photo["content_type"])
            response["X-Content-Type-Options"] = "nosniff"
            return response
        return JsonResponse({
            "id": uid, "name": data["name"], "role": data["role"], **presentation_fields(uid, data),
        })
    except ResourceNotFoundError:
        return not_found()
    except Exception as error:
        logger.error("Falló la consulta del perfil de presentación (%s).", type(error).__name__)
        return failure()


@never_cache
@require_GET
@firebase_auth
def user_profile(request, uid):
    return read_presentation(request, uid)


@never_cache
@require_GET
@firebase_auth
def user_photo(request, uid):
    return read_presentation(request, uid, image=True)

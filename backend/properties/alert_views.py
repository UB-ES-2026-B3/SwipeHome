"""API privada de avisos de nuevas viviendas (US13.3 y US13.5), Firebase Bearer."""
import json
import logging

from django.http import JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_http_methods

from accounts import repository
from accounts.authentication import firebase_role
from accounts.pagination import valid_document_id

logger = logging.getLogger(__name__)


@never_cache
@require_http_methods(["GET", "PUT"])
@firebase_role("BUYER")
def exploration_alerts(request):
    if request.GET:
        return JsonResponse({"error": "Parámetros no permitidos."}, status=400)
    if request.method == "PUT":
        if request.content_type != "application/json":
            return JsonResponse({"error": "Se requiere application/json."}, status=400)
        try:
            body = json.loads(request.body)
        except (ValueError, UnicodeDecodeError, RecursionError):
            return JsonResponse({"error": "Se requiere un objeto JSON válido."}, status=400)
        if not isinstance(body, dict) or set(body) != {"enabled"} or type(body["enabled"]) is not bool:
            return JsonResponse({"errors": {"enabled": "Debe ser un booleano."}}, status=400)
        try:
            return JsonResponse(repository.set_exploration_alerts(request.user.uid, body["enabled"]))
        except Exception as error:
            logger.error("Falló el guardado de alertas de exploración (%s).", type(error).__name__)
            return JsonResponse({"error": "No se pudo actualizar la preferencia de avisos."}, status=500)

    try:
        return JsonResponse(repository.get_exploration_alerts(request.user.uid))
    except Exception as error:
        logger.error("Falló la consulta de alertas de exploración (%s).", type(error).__name__)
        return JsonResponse({"error": "No se pudo consultar la preferencia de avisos."}, status=500)


@never_cache
@require_GET
@firebase_role("BUYER")
def explore_listing_detail(request, listing_id):
    if request.GET:
        return JsonResponse({"error": "Parámetros no permitidos."}, status=400)
    if not valid_document_id(listing_id):
        return JsonResponse({
            "error": {
                "code": "PROPERTY_NOT_AVAILABLE_IN_EXPLORER",
                "message": "Esta vivienda ya no está disponible en tu explorador.",
            }
        }, status=404)
    try:
        item = repository.get_explorer_listing(request.user.uid, listing_id)
    except Exception as error:
        logger.error("Falló la consulta individual en explorador (%s).", type(error).__name__)
        return JsonResponse({"error": "No se pudo consultar la vivienda."}, status=500)
    if item is None:
        return JsonResponse({
            "error": {
                "code": "PROPERTY_NOT_AVAILABLE_IN_EXPLORER",
                "message": "Esta vivienda ya no está disponible en tu explorador.",
            }
        }, status=404)
    return JsonResponse(item)

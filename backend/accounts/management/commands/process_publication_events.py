from django.core.management.base import BaseCommand, CommandError

from accounts import repository


class Command(BaseCommand):
    help = "Procesa eventos PROPERTY_PUBLISHED pendientes de US13 en lotes sin duplicar avisos."

    def add_arguments(self, parser):
        parser.add_argument("--limit", type=int, default=100)
        parser.add_argument("--batch-size", type=int, default=repository.PUBLICATION_EVENT_BATCH_SIZE)

    def handle(self, *args, **options):
        if not 1 <= options["limit"] <= 1000:
            raise CommandError("limit debe estar entre 1 y 1000.")
        if not 1 <= options["batch_size"] <= 500:
            raise CommandError("batch-size debe estar entre 1 y 500.")
        try:
            processed = repository.process_publication_events(
                limit=options["limit"],
                batch_size=options["batch_size"],
            )
        except Exception:
            raise CommandError("No se pudieron procesar los eventos de publicación; se pueden reintentar.") from None
        self.stdout.write(f"Eventos procesados: {processed}")

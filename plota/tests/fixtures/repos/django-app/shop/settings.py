INSTALLED_APPS = ["django.contrib.auth", "catalog", "orders"]
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": "shop",
    }
}
CELERY_BROKER_URL = "redis://localhost:6379/0"

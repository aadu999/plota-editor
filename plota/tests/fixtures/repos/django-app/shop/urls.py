from django.urls import path
from orders import views as order_views
from catalog import views as catalog_views

urlpatterns = [
    path("products/", catalog_views.product_list),
    path("products/<int:pk>/", catalog_views.product_detail),
    path("orders/", order_views.create_order),
]

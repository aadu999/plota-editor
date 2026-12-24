import requests
from .models import Order


def create_order(request):
    order = Order.objects.create(customer=request.user, status="new")
    requests.post("https://api.paymentprovider.com/v1/charges", json={"order": order.id})
    return order

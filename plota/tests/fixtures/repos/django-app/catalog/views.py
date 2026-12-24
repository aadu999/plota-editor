from .models import Product


def product_list(request):
    return list(Product.objects.all())


def product_detail(request, pk):
    return Product.objects.get(pk=pk)

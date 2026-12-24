provider "aws" {
  region = var.region
}

resource "aws_vpc" "main" {
  cidr_block = "10.0.0.0/16"
}

resource "aws_subnet" "private_a" {
  vpc_id            = aws_vpc.main.id
  cidr_block        = "10.0.1.0/24"
  availability_zone = "eu-west-1a"
}

resource "aws_subnet" "private_b" {
  vpc_id            = aws_vpc.main.id
  cidr_block        = "10.0.2.0/24"
  availability_zone = "eu-west-1b"
}

resource "aws_security_group" "lambda" {
  vpc_id = aws_vpc.main.id
}

resource "aws_iam_role" "lambda" {
  name               = "orders-lambda"
  assume_role_policy = "{}"
}

resource "aws_cloudfront_distribution" "site" {
  enabled = true
  origin {
    domain_name = aws_s3_bucket.site.bucket_regional_domain_name
    origin_id   = "site"
  }
}

resource "aws_s3_bucket" "site" {
  bucket = "orders-site"
}

resource "aws_apigatewayv2_api" "http" {
  name          = "orders-api"
  protocol_type = "HTTP"
}

resource "aws_apigatewayv2_integration" "create_order" {
  api_id           = aws_apigatewayv2_api.http.id
  integration_type = "AWS_PROXY"
  integration_uri  = aws_lambda_function.create_order.invoke_arn
}

resource "aws_apigatewayv2_route" "post_orders" {
  api_id    = aws_apigatewayv2_api.http.id
  route_key = "POST /orders"
  target    = "integrations/${aws_apigatewayv2_integration.create_order.id}"
}

resource "aws_lambda_function" "create_order" {
  function_name = "create-order"
  runtime       = "nodejs20.x"
  handler       = "handlers/createOrder.handler"
  role          = aws_iam_role.lambda.arn
  memory_size   = 512
  vpc_config {
    subnet_ids         = [aws_subnet.private_a.id, aws_subnet.private_b.id]
    security_group_ids = [aws_security_group.lambda.id]
  }
  environment {
    variables = {
      TABLE_NAME = aws_dynamodb_table.orders.name
      QUEUE_URL  = aws_sqs_queue.order_events.url
    }
  }
}

resource "aws_dynamodb_table" "orders" {
  name         = "orders"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"
}

resource "aws_sqs_queue" "order_events" {
  name = "order-events"
}

resource "aws_lambda_function" "send_receipt" {
  function_name = "send-receipt"
  runtime       = "nodejs20.x"
  handler       = "handlers/sendReceipt.handler"
  role          = aws_iam_role.lambda.arn
  environment {
    variables = {
      BUCKET = aws_s3_bucket.receipts.bucket
    }
  }
}

resource "aws_lambda_event_source_mapping" "receipts" {
  event_source_arn = aws_sqs_queue.order_events.arn
  function_name    = aws_lambda_function.send_receipt.arn
}

resource "aws_s3_bucket" "receipts" {
  bucket = "order-receipts"
}

resource "aws_cloudwatch_log_group" "create_order" {
  name = "/aws/lambda/create-order"
}

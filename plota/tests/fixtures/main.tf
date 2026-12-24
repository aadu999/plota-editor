provider "aws" {
  region = "eu-west-1"
}

resource "aws_s3_bucket" "assets" {
  bucket = "acme-assets"
}

resource "aws_dynamodb_table" "sessions" {
  name         = "sessions"
  hash_key     = "id"
  billing_mode = "PAY_PER_REQUEST"
}

resource "aws_lambda_function" "api" {
  function_name = "acme-api"
  role          = aws_iam_role.api.arn
  environment {
    variables = {
      BUCKET = aws_s3_bucket.assets.id
      TABLE  = aws_dynamodb_table.sessions.name
    }
  }
}

resource "aws_iam_role" "api" {
  name = "acme-api"
}

resource "aws_apigatewayv2_api" "http" {
  name          = "acme-http"
  protocol_type = "HTTP"
  target        = aws_lambda_function.api.arn
}

resource "aws_cloudwatch_log_group" "api" {
  name = "/aws/lambda/${aws_lambda_function.api.function_name}"
}

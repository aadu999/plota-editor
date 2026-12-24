import { Stack, type StackProps } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as apigw from 'aws-cdk-lib/aws-apigateway';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import type { Construct } from 'constructs';

export class BillingStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    const queue = new sqs.Queue(this, 'InvoiceEvents');
    const table = new dynamodb.Table(this, 'Ledger', { partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING } });
    const fn = new lambda.Function(this, 'PostToLedger', {
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset('dist'),
      environment: { TABLE: table.tableName },
    });
    table.grantWriteData(fn);
    fn.addEventSource(new SqsEventSource(queue));
    const reports = new lambda.Function(this, 'Reports', { runtime: lambda.Runtime.NODEJS_20_X, handler: 'reports.handler', code: lambda.Code.fromAsset('dist') });
    table.grantReadData(reports);
    new apigw.LambdaRestApi(this, 'ReportsApi', { handler: reports });
  }
}

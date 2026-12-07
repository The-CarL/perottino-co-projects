"""Generate the CloudFormation template without an artifact bucket."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def source():
    return ((ROOT / 'handler.py').read_text(encoding='utf-8')
            + '\nHTML = ' + repr((ROOT / 'index.html').read_text(encoding='utf-8')) + '\n')


def template():
    fn = {'Ref': 'Page'}
    return {
        'Parameters': {'RuntimeRoleArn': {'Type': 'String'}},
        'Resources': {
            'Page': {'Type': 'AWS::Lambda::Function', 'Properties': {
                'FunctionName': {'Ref': 'AWS::StackName'},
                'Role': {'Ref': 'RuntimeRoleArn'}, 'Runtime': 'python3.13',
                'Handler': 'index.lambda_handler', 'Timeout': 3, 'MemorySize': 128,
                'Code': {'ZipFile': source()},
            }},
            'PageUrl': {'Type': 'AWS::Lambda::Url', 'Properties': {
                'TargetFunctionArn': {'Fn::GetAtt': ['Page', 'Arn']}, 'AuthType': 'NONE',
            }},
            'PublicUrlPermission': {'Type': 'AWS::Lambda::Permission', 'Properties': {
                'FunctionName': fn, 'Principal': '*', 'Action': 'lambda:InvokeFunctionUrl',
                'FunctionUrlAuthType': 'NONE',
            }},
            'PublicUrlOnlyInvoke': {'Type': 'AWS::Lambda::Permission', 'Properties': {
                'FunctionName': fn, 'Principal': '*', 'Action': 'lambda:InvokeFunction',
                'InvokedViaFunctionUrl': True,
            }},
        },
        'Outputs': {'PageUrl': {'Value': {'Fn::GetAtt': ['PageUrl', 'FunctionUrl']}}},
    }


if __name__ == '__main__':
    print(json.dumps(template(), indent=2))

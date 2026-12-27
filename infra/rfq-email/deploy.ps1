param(
  [Parameter(Mandatory)] [string]$Stack,
  [Parameter(Mandatory)] [string]$ReceiptRuleSet,
  [Parameter(Mandatory)] [string]$ArtifactBucket,
  [Parameter(Mandatory)] [string]$SecretArn,
  [Parameter(Mandatory)] [string]$IngestUrl,
  [switch]$DisableGuardDuty
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$region = 'af-south-1'
$enableGuardDuty = if ($DisableGuardDuty) { 'false' } else { 'true' }
aws sts get-caller-identity --region $region
aws ses describe-active-receipt-rule-set --region $region
aws ses describe-receipt-rule-set --region $region --rule-set-name $ReceiptRuleSet
$zip = Join-Path ([IO.Path]::GetTempPath()) ("freightics-mail-" + [guid]::NewGuid() + ".zip")
try {
  Compress-Archive -LiteralPath (Join-Path $PSScriptRoot 'handler.py') -DestinationPath $zip
  $key = "freightics-rfq/" + (Get-FileHash $zip).Hash + ".zip"
  aws s3 cp $zip "s3://$ArtifactBucket/$key" --region $region
  aws cloudformation deploy --region $region --stack-name $Stack --template-file (Join-Path $PSScriptRoot 'template.json') --capabilities CAPABILITY_IAM --no-execute-changeset --parameter-overrides "ReceiptRuleSet=$ReceiptRuleSet" "ArtifactBucket=$ArtifactBucket" "ArtifactKey=$key" "SecretArn=$SecretArn" "IngestUrl=$IngestUrl" "EnableGuardDuty=$enableGuardDuty"
} finally {
  if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }
}

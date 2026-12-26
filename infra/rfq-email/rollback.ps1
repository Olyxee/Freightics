param([Parameter(Mandatory)] [string]$ReceiptRuleSet, [Parameter(Mandatory)] [string]$Stack)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$rule = aws ses describe-receipt-rule --region af-south-1 --rule-set-name $ReceiptRuleSet --rule-name "$Stack-inbound" --query Rule --output json | Out-String | ConvertFrom-Json
if ($rule.Name -ne "$Stack-inbound" -or @($rule.Recipients).Count -ne 1 -or $rule.Recipients[0] -ne 'inbound.freightics.olyxee.com') { throw 'Unexpected receipt rule' }
$rule.Enabled = $false
$payload = @{RuleSetName = $ReceiptRuleSet; Rule = $rule} | ConvertTo-Json -Depth 20 -Compress
aws ses update-receipt-rule --region af-south-1 --cli-input-json $payload

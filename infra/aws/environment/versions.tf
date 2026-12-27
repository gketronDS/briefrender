terraform {
  # Works with Terraform and with OpenTofu. 1.10 is the first of both that can lock the state in S3.
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }

  # What Terraform knows about the real resources. The bucket's name is given at `init`, because
  # it holds the account's number, which does not belong in a public repository. So is the key,
  # staging.tfstate or production.tfstate: with one key, the second environment would replace the
  # first.
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  # Stops a run that is signed in to the wrong account, such as the one of another website.
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      Project   = "briefrender"
      ManagedBy = "terraform"
    }
  }
}

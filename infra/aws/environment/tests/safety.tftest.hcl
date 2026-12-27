# Checks the promises that protect customer data. AWS is a stand-in here: nothing is created, no
# account is needed and nothing is sent. Run with `terraform init -backend=false` and then
# `terraform test`. It shows what the files ask for, not that AWS accepts it.

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-west-2a", "us-west-2b", "us-west-2c"] }
  }
}

variables {
  account_id    = "111122223333"
  app_image_tag = "test"
}

run "staging" {
  command = plan

  assert {
    condition     = module.database.is_public == false
    error_message = "The database must not have a public address."
  }

  assert {
    condition     = module.database.is_encrypted
    error_message = "The database must be encrypted."
  }

  assert {
    condition     = module.worker.has_aws_rights == false
    error_message = "A worker opens strangers' files, so it must have no rights in AWS."
  }

  assert {
    condition     = module.server.asks_for_token
    error_message = "The server must ask for a token before it hands out its AWS rights."
  }

  assert {
    condition     = module.files.is_closed_to_the_public && module.tracking_records.is_closed_to_the_public
    error_message = "Every bucket must block public access."
  }

  assert {
    condition     = module.database.is_protected == false
    error_message = "Staging can be thrown away, so it must be possible to delete its database."
  }
}

run "production" {
  command = plan

  variables {
    environment = "production"
  }

  assert {
    condition     = module.database.is_protected
    error_message = "The production database must refuse to be deleted."
  }
}

run "an_unknown_environment_is_refused" {
  command = plan

  variables {
    environment = "test"
  }

  expect_failures = [var.environment]
}
